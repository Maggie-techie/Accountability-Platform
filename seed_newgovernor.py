import argparse
import os
import re
from datetime import datetime, UTC
from pathlib import Path
from dotenv import load_dotenv
from openpyxl import load_workbook
from pymongo import MongoClient, ASCENDING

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

EXCEL_FILE = BASE_DIR / "Nyeri_Governor_Fiscal_2022_2027(AutoRecovered).xlsx"
DB_NAME = "Accountability"
COUNTY_NAME = "Nyeri"
COUNTY_CODE = "019"

parser = argparse.ArgumentParser(description="Seed Nyeri County Government data directly to MongoDB Atlas")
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
        cleaned = re.sub(r"\.{2,}", ".", val)
        cleaned = re.sub(r"[^\d.\-]", "", cleaned)
        try:
            return float(cleaned) if cleaned else default
        except ValueError:
            return default
    return default


def parse_banner(text):
    fy_match = re.search(r"FY\s*(\d{4}/\d{2})", text, re.IGNORECASE)
    fy = fy_match.group(1) if fy_match else "Unknown"
    if "First Quarter" in text or "Q1" in text:
        period = "Q1"
    elif "Q3" in text:
        period = "Q3"
    else:
        period = "Full Year"
    return fy, period


if not EXCEL_FILE.exists():
    raise FileNotFoundError(f"Missing {EXCEL_FILE.name} in {BASE_DIR}.")

print("Connecting to MongoDB Atlas...")
client = MongoClient(args.uri, serverSelectionTimeoutMS=10000)
client.admin.command("ping")
db = client[DB_NAME]

# Clear only Nyeri (019) county collections in Atlas
for col_name in [
    "county_leaders",
    "county_finances",
    "county_audit_findings",
    "department_absorption",
]:
    db[col_name].delete_many({"county_code": COUNTY_CODE})

wb = load_workbook(EXCEL_FILE, data_only=True)
now = datetime.now(UTC)

# 1. Governor profile
db["county_leaders"].insert_one({
    "name": "Mutahi Kahiga",
    "role": "Governor",
    "county": COUNTY_NAME,
    "county_code": COUNTY_CODE,
    "level": "county",
    "party": "UDA",
    "tenure": "2022-2027",
    "created_at": now,
})

# 2. Fiscal overview (Sheet 1)
sheet1 = wb["Governor & County Overview"]
finance_docs = []
year_cols = [("2022/23", 2), ("2023/24", 3), ("2024/25", 4), ("2025/26", 5)]

for row in sheet1.iter_rows(min_row=4, values_only=True):
    if not row[0] or "TOTAL" in str(row[0]).upper():
        continue
    source = re.sub(r"\s+", " ", str(row[0])).strip()
    desc = str(row[1]).strip() if row[1] else ""
    note = str(row[7]).strip() if len(row) > 7 and row[7] else ""
    for fy, col_idx in year_cols:
        if isinstance(row[col_idx], (int, float)):
            amt_b = float(row[col_idx])
            finance_docs.append({
                "county": COUNTY_NAME,
                "county_code": COUNTY_CODE,
                "level": "county",
                "governor": "Mutahi Kahiga",
                "revenue_source": source,
                "description": desc,
                "financial_year": fy,
                "amount_kshb": amt_b,
                "amount_kshm": round(amt_b * 1000, 2),
                "notes": note,
                "created_at": now,
            })

if finance_docs:
    db["county_finances"].insert_many(finance_docs)

# 3. County OAG audit findings (Sheet 2, starting at row 4)
sheet2 = wb["OAG Audit Findings"]
audit_docs = []

for idx, row in enumerate(sheet2.iter_rows(min_row=4, values_only=True), start=1):
    if not row[0]:
        continue
    severity_text = str(row[3]).strip() if row[3] else ""
    adverse = str(row[4]).strip() if row[4] else ""
    rec = str(row[5]).strip() if row[5] else ""
    is_misappropriation = (
        "adverse" in severity_text.lower()
        or "high" in severity_text.lower()
    )

    audit_docs.append({
        "finding_id": f"NYERI-COUNTY-OAG-{str(idx).zfill(3)}",
        "county": COUNTY_NAME,
        "county_code": COUNTY_CODE,
        "level": "county",
        "governor": "Mutahi Kahiga",
        "category": re.sub(r"\s+", " ", str(row[0])).strip(),
        "financial_year": re.sub(r"\s+", " ", str(row[1])).strip() if row[1] else "",
        "amount_flagged_kshm": parse_number(row[2], 0.0),
        "severity": severity_text,
        "finding_type": "misappropriation" if is_misappropriation else "correct",
        "misappropriation_notes": adverse,
        "recommendation": rec,
        "created_at": now,
    })

if audit_docs:
    db["county_audit_findings"].insert_many(audit_docs)

# 4. Department spending tracker (Sheet 3)
sheet3 = wb["Dept Spending Tracker"]
dept_docs = []
current_fy = None
current_period = None

for row in sheet3.iter_rows(values_only=True):
    cell0 = str(row[0]).strip() if row[0] else ""
    if not cell0:
        continue
    if cell0.upper().startswith("NYERI COUNTY") and "FY" in cell0.upper():
        current_fy, current_period = parse_banner(cell0)
        continue
    if current_period == "Q1":
        continue
    if cell0.startswith("Source:") or "Department" in cell0 or "TOTAL" in cell0.upper():
        continue

    raw_rate = parse_number(row[3], 0.0)
    norm_rate = round(raw_rate * 100, 2) if 0 < raw_rate <= 1.0 else round(raw_rate, 2)

    dept_docs.append({
        "county": COUNTY_NAME,
        "county_code": COUNTY_CODE,
        "level": "county",
        "department": re.sub(r"\s+", " ", cell0),
        "financial_year": current_fy,
        "reporting_period": current_period,
        "approved_budget_kshm": parse_number(row[1], 0.0),
        "q3_spend_kshm": parse_number(row[2], 0.0),
        "absorption_rate": norm_rate,
        "remaining_budget_kshm": parse_number(row[4], 0.0),
        "projected_year_end": parse_number(row[5], 0.0),
        "status": str(row[6]).strip() if row[6] else "",
        "issues": str(row[7]).strip() if row[7] else "",
        "created_at": now,
    })

if dept_docs:
    db["department_absorption"].insert_many(dept_docs)

db["county_leaders"].create_index([("county_code", ASCENDING)])
db["county_finances"].create_index([("county_code", ASCENDING), ("financial_year", ASCENDING)])
db["county_audit_findings"].create_index([("county_code", ASCENDING)])
db["department_absorption"].create_index([("county_code", ASCENDING), ("financial_year", ASCENDING)])

print(f"Atlas seeded! Fin: {len(finance_docs)}, Audit: {len(audit_docs)}, Dept: {len(dept_docs)}")
