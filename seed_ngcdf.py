import argparse
import os
import re
from datetime import datetime, UTC
from pathlib import Path
from dotenv import load_dotenv
from openpyxl import load_workbook
from pymongo import MongoClient, ASCENDING, TEXT

BASE_DIR = Path(__file__).resolve().parent
for candidate in [
    BASE_DIR / ".env",
    BASE_DIR / "backend" / ".env",
    BASE_DIR.parent / ".env",
]:
    if candidate.exists():
        load_dotenv(dotenv_path=candidate, override=True)
        break
else:
    load_dotenv(override=True)

EXCEL_FILE = BASE_DIR / "Nyeri_NGCDF_2022_2027.xlsx"
DB_NAME = "Accountability"
COUNTY_NAME = "Nyeri"
COUNTY_CODE = "019"

ALLOWED_CONSTITUENCIES = {
    "Tetu": "tetu",
    "Kieni": "kieni",
    "Mathira": "mathira",
    "Othaya": "othaya",
    "Mukurweini": "mukurweini",
    "Nyeri Town": "nyeri_town",
}
ALLOWED_SLUGS = list(ALLOWED_CONSTITUENCIES.values())

parser = argparse.ArgumentParser(description="Seed Nyeri NG-CDF data directly to MongoDB Atlas")
parser.add_argument(
    "--uri",
    default=os.getenv("MONGODB_URI"),
    help="MongoDB Atlas URI (defaults to MONGODB_URI in .env)",
)
args = parser.parse_args()

if not args.uri:
    raise ValueError(
        f"MONGODB_URI not found in .env (checked {BASE_DIR / '.env'} and {BASE_DIR / 'backend' / '.env'}) and no --uri was passed."
    )


def parse_number(val, default=0.0):
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        cleaned = re.sub(r"[^\d.\-]", "", val)
        try:
            return float(cleaned) if cleaned else default
        except ValueError:
            return default
    return default


def parse_bullets(raw):
    if not raw:
        return []
    return [line.strip().lstrip("•").strip() for line in str(raw).split("\n") if line.strip()]


if not EXCEL_FILE.exists():
    raise FileNotFoundError(f"Missing {EXCEL_FILE.name} in {BASE_DIR}.")

print("Connecting to MongoDB Atlas...")
client = MongoClient(args.uri, serverSelectionTimeoutMS=10000)
client.admin.command("ping")
db = client[DB_NAME]

# Clear Nyeri (019) records and any legacy rows using the 6 Nyeri slugs
db["allocations"].delete_many({
    "$or": [{"county_code": COUNTY_CODE}, {"constituency_slug": {"$in": ALLOWED_SLUGS}}]
})
db["audit_findings"].delete_many({
    "$or": [{"county_code": COUNTY_CODE}, {"constituency_slug": {"$in": ALLOWED_SLUGS}}]
})
db["constituencies"].delete_many({
    "$or": [{"county_code": COUNTY_CODE}, {"slug": {"$in": ALLOWED_SLUGS}}]
})
db["mps"].delete_many({
    "$or": [{"county_code": COUNTY_CODE}, {"constituency_slug": {"$in": ALLOWED_SLUGS}}]
})

wb = load_workbook(EXCEL_FILE, data_only=True)
overview_sheet = wb["Overview"]
findings_sheet = wb["Audit Findings Detail"]
now = datetime.now(UTC)

findings_by_slug = {}
for row in findings_sheet.iter_rows(min_row=4, max_row=9, values_only=True):
    if not row[0]:
        continue
    cname = str(row[0]).strip()
    if cname not in ALLOWED_CONSTITUENCIES:
        continue
    slug = ALLOWED_CONSTITUENCIES[cname]
    findings_by_slug[slug] = {
        "fy_reviewed": str(row[2]).strip() if row[2] else "",
        "amount_at_risk": str(row[3]).strip() if row[3] else "",
        "amount_at_risk_kshm": parse_number(row[3], 0.0),
        "misappropriations": parse_bullets(row[4]),
        "correct": parse_bullets(row[5]),
    }

constituency_docs, allocation_docs, finding_docs, mp_docs = [], [], [], []
fy_cols = [
    ("FY2022_23", "2022/23", 2),
    ("FY2023_24", "2023/24", 3),
    ("FY2024_25", "2024/25", 4),
    ("FY2025_26", "2025/26", 5),
]

for row in overview_sheet.iter_rows(min_row=4, max_row=9, values_only=True):
    if not row[0] or "TOTAL" in str(row[0]).upper():
        continue
    cname = str(row[0]).strip()
    if cname not in ALLOWED_CONSTITUENCIES:
        continue

    slug = ALLOWED_CONSTITUENCIES[cname]
    mp_name = str(row[1]).strip() if row[1] else ""
    raw_status = str(row[7]).strip() if row[7] else "Qualified"
    clean_status = raw_status.replace("*", "").strip()
    detail = findings_by_slug.get(slug, {})

    alloc_map = {}
    for fy_key, fy_label, col_idx in fy_cols:
        amt = parse_number(row[col_idx], 0.0)
        alloc_map[fy_key] = amt
        allocation_docs.append({
            "constituency": cname,
            "constituency_slug": slug,
            "mp_name": mp_name,
            "fy_key": fy_key,
            "fy_display": fy_label,
            "amount_kshm": amt,
            "county": COUNTY_NAME,
            "county_code": COUNTY_CODE,
            "level": "constituency",
        })

    mis_items = [
        {"id": f"{slug.upper()}-M-{str(i+1).zfill(3)}", "finding": text, "finding_type": "misappropriation"}
        for i, text in enumerate(detail.get("misappropriations", []))
    ]
    cor_items = [
        {"id": f"{slug.upper()}-C-{str(i+1).zfill(3)}", "note": text, "finding_type": "correct_appropriation"}
        for i, text in enumerate(detail.get("correct", []))
    ]

    for m in mis_items:
        finding_docs.append({
            **m,
            "constituency": cname,
            "constituency_slug": slug,
            "mp_name": mp_name,
            "county": COUNTY_NAME,
            "county_code": COUNTY_CODE,
            "level": "constituency",
        })
    for c in cor_items:
        finding_docs.append({
            **c,
            "constituency": cname,
            "constituency_slug": slug,
            "mp_name": mp_name,
            "county": COUNTY_NAME,
            "county_code": COUNTY_CODE,
            "level": "constituency",
        })

    total_alloc = round(sum(alloc_map.values()), 2)

    constituency_docs.append({
        "slug": slug,
        "name": cname,
        "county": COUNTY_NAME,
        "county_code": COUNTY_CODE,
        "level": "constituency",
        "mp": {"name": mp_name, "party": "UDA", "tenure": "2022-2027", "gender": "Male"},
        "audit_status": clean_status,
        "oag_opinion": clean_status,
        "allocations_kshm": alloc_map,
        "total_allocation_kshm": total_alloc,
        "misappropriations": mis_items,
        "correct_appropriations": cor_items,
        "fy_reviewed": detail.get("fy_reviewed", ""),
        "amount_at_risk": detail.get("amount_at_risk", ""),
        "amount_at_risk_kshm": detail.get("amount_at_risk_kshm", 0.0),
        "created_at": now,
        "updated_at": now,
    })

    mp_docs.append({
        "name": mp_name,
        "party": "UDA",
        "tenure": "2022-2027",
        "constituency": cname,
        "constituency_slug": slug,
        "county": COUNTY_NAME,
        "county_code": COUNTY_CODE,
        "level": "constituency",
        "total_allocation_kshm": total_alloc,
        "misappropriation_count": len(mis_items),
        "correct_appropriation_count": len(cor_items),
        "oag_opinion": clean_status,
        "audit_status": clean_status,
        "amount_at_risk": detail.get("amount_at_risk", ""),
        "amount_at_risk_kshm": detail.get("amount_at_risk_kshm", 0.0),
    })

if constituency_docs:
    db["constituencies"].insert_many(constituency_docs)
if allocation_docs:
    db["allocations"].insert_many(allocation_docs)
if finding_docs:
    db["audit_findings"].insert_many(finding_docs)
if mp_docs:
    db["mps"].insert_many(mp_docs)

db["constituencies"].create_index([("slug", ASCENDING)], unique=True)
db["constituencies"].create_index([("county_code", ASCENDING)])
db["constituencies"].create_index([("name", TEXT), ("mp.name", TEXT)])
db["allocations"].create_index([("constituency_slug", ASCENDING), ("fy_key", ASCENDING)])
db["allocations"].create_index([("county_code", ASCENDING)])
db["audit_findings"].create_index([("constituency_slug", ASCENDING)])
db["audit_findings"].create_index([("county_code", ASCENDING)])
db["mps"].create_index([("constituency_slug", ASCENDING)], unique=True)
db["mps"].create_index([("county_code", ASCENDING)])

print(
    f"Atlas seeded! Constituencies: {len(constituency_docs)}, "
    f"Allocations: {len(allocation_docs)}, Findings: {len(finding_docs)}, MPs: {len(mp_docs)}"
)
