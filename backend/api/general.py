from datetime import datetime, timezone
from flask import Blueprint, request, jsonify
from werkzeug.security import generate_password_hash
from api.database.connection import get_db
import csv
import io
import logging
import os
import sys
import threading
import uuid

try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None

# Add the ml_models directory to the path
_ML_MODELS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "ml_models"))
if _ML_MODELS_DIR not in sys.path:
    sys.path.append(_ML_MODELS_DIR)

general_bp = Blueprint("general", __name__)
admin_pdfs_bp = Blueprint("admin_pdfs", __name__)

# Prevents two training runs from overlapping (e.g. a double click)
_train_lock = threading.Lock()

NYERI_COUNTY_CODE = "019"
NYERI_CONSTITUENCIES = {
    "tetu",
    "kieni",
    "mathira",
    "othaya",
    "mukurweini",
    "nyeri_town",
}

# Staging store for preview -> commit (keeps unconfirmed PDF extracts out of live collections)
PDF_STAGING_JOBS = {}

ALLOWED_REVIEW_CATEGORIES = {
    "Service Delivery",
    "Project Implementation",
    "Budget Transparency",
    "Audit Accountability",
    # Keep legacy categories valid for existing records
    "General Experience",
    "Data Accuracy",
    "Bug / Technical",
    "Feature Suggestion",
}


def _load_gnn_detector():
    """
    Lazy-load the GNN detector ONLY when training or running detection.
    Do NOT call this inside admin_summary or status checks.
    """
    try:
        from ml_models.gnn_anomaly_detector import get_gnn_detector
        return get_gnn_detector(), None
    except Exception as e:
        logging.warning(f"GNN anomaly detector not available: {e}")
        return None, str(e)


def _read_gnn_status_lightweight():
    """Read GNN status from JSON metadata without importing PyTorch."""
    try:
        from ml_models.gnn_anomaly_detector import get_gnn_status_metadata
        return get_gnn_status_metadata()
    except Exception as e:
        logging.warning(f"Could not read GNN status metadata: {e}")
        return {"model_available": False, "is_trained": False, "trained_at": None}


def _int_arg(name, default, minimum=1, maximum=None):
    """Parse an int query param without raising on bad input."""
    try:
        value = int(request.args.get(name, default))
    except (TypeError, ValueError):
        value = default
    value = max(minimum, value)
    if maximum is not None:
        value = min(value, maximum)
    return value


def normalize_severity(value):
    """Map free-text severities ('Qualified / Medium', 'Ongoing Liability') to High/Medium/Low."""
    text = (value or "").lower()
    if "high" in text or "adverse" in text:
        return "High"
    if "medium" in text:
        return "Medium"
    return "Low"


def _is_nyeri_page(text: str) -> bool:
    """Filter pages early so only Nyeri (019) or its six constituencies are parsed."""
    lowered = (text or "").lower()
    if "nyeri" in lowered or NYERI_COUNTY_CODE in lowered:
        return True
    return any(slug.replace("_", " ") in lowered for slug in NYERI_CONSTITUENCIES)


def _extract_nyeri_pdf_items(file_bytes: bytes, file_name: str, report_type: str, financial_year: str):
    """Extract only Nyeri-relevant pages/items with source_ref audit metadata."""
    if PdfReader is None:
        return [], "pypdf is not installed; install pypdf to extract text from PDFs."

    reader = PdfReader(io.BytesIO(file_bytes))
    items = []

    for page_num, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        if not _is_nyeri_page(text):
            continue

        lines = [line.strip() for line in text.splitlines() if line.strip()]
        snippet = " | ".join(lines[:3])[:220] if lines else "Nyeri reference found"

        items.append({
            "label": snippet,
            "county": "Nyeri",
            "county_code": NYERI_COUNTY_CODE,
            "financial_year": financial_year,
            "source_ref": {
                "file_name": file_name,
                "page": page_num,
                "report_type": report_type,
                "financial_year": financial_year,
                "county_code": NYERI_COUNTY_CODE,
            },
        })

    return items, None


def parse_csv_content(content):
    """Parse CSV content into list of dicts."""
    reader = csv.DictReader(io.StringIO(content))
    return list(reader)


# ---------------------------------------------------------------------------
# Admin PDF Preview & Commit Endpoints (Scoped to Nyeri 019)
# ---------------------------------------------------------------------------
@admin_pdfs_bp.route("/pdfs/preview", methods=["POST"])
def admin_pdf_preview():
    try:
        file = request.files.get("file")
        if not file or not file.filename:
            return jsonify({"success": False, "error": "No PDF file provided"}), 400

        dataset_type = (request.form.get("dataset_type") or "constituencies").strip()
        financial_year = (request.form.get("financial_year") or "").strip()
        county_code = (request.form.get("county_code") or NYERI_COUNTY_CODE).strip()
        report_type = (
            request.form.get("report_type")
            or ("OAG" if dataset_type == "audit_findings" else "CBIRR")
        ).strip()

        if county_code != NYERI_COUNTY_CODE:
            return jsonify({
                "success": False,
                "error": f"Only Nyeri County ({NYERI_COUNTY_CODE}) is allowed.",
            }), 400

        items, warning = _extract_nyeri_pdf_items(
            file_bytes=file.read(),
            file_name=file.filename,
            report_type=report_type,
            financial_year=financial_year,
        )

        job_id = str(uuid.uuid4())
        PDF_STAGING_JOBS[job_id] = {
            "file_name": file.filename,
            "dataset_type": dataset_type,
            "county": "Nyeri",
            "county_code": NYERI_COUNTY_CODE,
            "financial_year": financial_year,
            "report_type": report_type,
            "items": items,
            "created_at": datetime.now(timezone.utc),
        }

        preview_table = [["Page", "Report", "Nyeri Extract"]] + [
            [
                row["source_ref"]["page"],
                row["source_ref"]["report_type"],
                row["label"][:95],
            ]
            for row in items[:5]
        ]

        return jsonify({
            "success": True,
            "job_id": job_id,
            "items": items,
            "preview": preview_table if len(preview_table) > 1 else None,
            "warning": warning,
        }), 200

    except Exception as e:
        logging.exception("Error previewing Nyeri PDF")
        return jsonify({"success": False, "error": "Failed to preview PDF", "details": str(e)}), 500


@admin_pdfs_bp.route("/pdfs/commit", methods=["POST"])
def admin_pdf_commit():
    try:
        file = request.files.get("file")
        dataset_type = (request.form.get("dataset_type") or "constituencies").strip()
        county = (request.form.get("county") or "Nyeri").strip()
        county_code = (request.form.get("county_code") or NYERI_COUNTY_CODE).strip()
        financial_year = (request.form.get("financial_year") or "").strip()
        job_id = (request.form.get("job_id") or "").strip()

        if county_code != NYERI_COUNTY_CODE or county.lower() != "nyeri":
            return jsonify({
                "success": False,
                "error": f"Rejected: records must belong to Nyeri County ({NYERI_COUNTY_CODE}).",
            }), 400

        report_type = "OAG" if dataset_type == "audit_findings" else "CBIRR"
        file_name = file.filename if file and file.filename else "nyeri_report.pdf"
        items = []

        if job_id and job_id in PDF_STAGING_JOBS:
            staged = PDF_STAGING_JOBS[job_id]
            items = staged.get("items", [])
            file_name = staged.get("file_name", file_name)
            report_type = staged.get("report_type", report_type)
        elif file and file.filename:
            items, _ = _extract_nyeri_pdf_items(
                file_bytes=file.read(),
                file_name=file_name,
                report_type=report_type,
                financial_year=financial_year,
            )

        db = get_db()
        collection_map = {
            "constituencies": db.county_finances,
            "allocations": db.allocations,
            "audit_findings": db.county_audit_findings,
            "departmental_spending": db.department_absorption,
        }
        target_col = collection_map.get(dataset_type, db.county_finances)

        imported_count = 0
        now = datetime.now(timezone.utc)
        for item in items:
            doc = {
                "county": "Nyeri",
                "county_code": NYERI_COUNTY_CODE,
                "financial_year": financial_year,
                "dataset_type": dataset_type,
                "summary": item.get("label", ""),
                "source_ref": item.get("source_ref") or {
                    "file_name": file_name,
                    "page": None,
                    "report_type": report_type,
                    "financial_year": financial_year,
                    "county_code": NYERI_COUNTY_CODE,
                },
                "created_at": now,
                "updated_at": now,
            }
            target_col.insert_one(doc)
            imported_count += 1

        PDF_STAGING_JOBS.pop(job_id, None)

        return jsonify({
            "success": True,
            "recordsImported": imported_count,
            "county_code": NYERI_COUNTY_CODE,
            "dataset_type": dataset_type,
        }), 200

    except Exception as e:
        logging.exception("Error committing Nyeri PDF")
        return jsonify({"success": False, "error": "Failed to commit PDF", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Public Leader Reviews & Rankings Endpoints
# ---------------------------------------------------------------------------
@general_bp.route("/reviews", methods=["GET"])
def get_public_reviews():
    """Retrieve public citizen leader reviews, overall metrics, and leader rankings."""
    try:
        db = get_db()
        category = request.args.get("category")
        constituency_slug = request.args.get("constituency_slug")
        leader_id = request.args.get("leader_id")
        page = _int_arg("page", 1)
        limit = _int_arg("limit", 12, maximum=50)
        skip = (page - 1) * limit

        query = {"status": "approved"}
        if category and category != "All":
            query["category"] = category
        if constituency_slug and constituency_slug != "All":
            query["constituency_slug"] = constituency_slug
        if leader_id and leader_id != "All":
            query["leader_id"] = leader_id

        cursor = db.user_reviews.find(query).sort([("created_at", -1)]).skip(skip).limit(limit)
        reviews = []
        for doc in cursor:
            doc["_id"] = str(doc["_id"])
            if isinstance(doc.get("created_at"), datetime):
                doc["created_at"] = doc["created_at"].isoformat()
            reviews.append(doc)

        total = db.user_reviews.count_documents(query)

        stats_pipeline = [
            {"$match": {"status": "approved"}},
            {
                "$group": {
                    "_id": None,
                    "avg_rating": {"$avg": "$rating"},
                    "total_reviews": {"$sum": 1},
                }
            },
        ]
        stats_res = list(db.user_reviews.aggregate(stats_pipeline))
        stats = {
            "average_rating": round(stats_res[0]["avg_rating"], 1) if stats_res else 0.0,
            "total_reviews": stats_res[0]["total_reviews"] if stats_res else 0,
        }

        rankings_pipeline = [
            {"$match": {"status": "approved", "leader_id": {"$exists": True, "$ne": ""}}},
            {
                "$group": {
                    "_id": "$leader_id",
                    "leader_name": {"$last": "$leader_name"},
                    "leader_type": {"$last": "$leader_type"},
                    "constituency_slug": {"$last": "$constituency_slug"},
                    "average_rating": {"$avg": "$rating"},
                    "review_count": {"$sum": 1},
                }
            },
            {"$sort": {"average_rating": -1, "review_count": -1}},
        ]
        leader_rankings = [
            {
                "leader_id": row["_id"],
                "leader_name": row.get("leader_name") or row["_id"],
                "leader_type": row.get("leader_type") or ("governor" if row["_id"] == "governor" else "constituency"),
                "constituency_slug": row.get("constituency_slug") or "",
                "average_rating": round(float(row["average_rating"]), 2),
                "review_count": int(row["review_count"]),
            }
            for row in db.user_reviews.aggregate(rankings_pipeline)
        ]

        return jsonify({
            "success": True,
            "reviews": reviews,
            "stats": stats,
            "leader_rankings": leader_rankings,
            "pagination": {
                "page": page,
                "limit": limit,
                "total": total,
                "pages": (total + limit - 1) // limit,
            },
        }), 200

    except Exception as e:
        logging.exception("Error fetching public reviews")
        return jsonify({"error": "Failed to fetch reviews", "details": str(e)}), 500


@general_bp.route("/reviews", methods=["POST"])
def create_public_review():
    """Allow any visitor to submit a public rating and review for a leader."""
    try:
        db = get_db()
        data = request.get_json(silent=True) or {}

        message = str(
            data.get("message")
            or data.get("comment")
            or data.get("review")
            or ""
        ).strip()
        if not message:
            return jsonify({"error": "Review message is required."}), 400
        if len(message) > 1500:
            return jsonify({"error": "Review message cannot exceed 1500 characters."}), 400

        try:
            rating = int(data.get("rating", 5))
        except (TypeError, ValueError):
            rating = 5
        rating = max(1, min(5, rating))

        author_name = str(
            data.get("author_name")
            or data.get("reviewer_name")
            or ""
        ).strip()[:80] or "Nyeri Citizen"

        category = str(data.get("category", "Service Delivery")).strip()
        if category not in ALLOWED_REVIEW_CATEGORIES:
            category = "Service Delivery"

        constituency_slug = str(data.get("constituency_slug", "")).strip()
        leader_id = str(data.get("leader_id") or constituency_slug or "governor").strip()
        leader_type = str(
            data.get("leader_type")
            or ("governor" if leader_id == "governor" else "constituency")
        ).strip()
        leader_name = str(data.get("leader_name") or "").strip()[:120]

        review_doc = {
            "author_name": author_name,
            "leader_id": leader_id,
            "leader_type": leader_type,
            "leader_name": leader_name,
            "constituency_slug": constituency_slug,
            "category": category,
            "rating": rating,
            "message": message,
            "status": "approved",
            "created_at": datetime.now(timezone.utc),
        }

        res = db.user_reviews.insert_one(review_doc)
        review_doc["_id"] = str(res.inserted_id)
        review_doc["created_at"] = review_doc["created_at"].isoformat()

        return jsonify({
            "success": True,
            "message": "Thank you! Your leader rating has been published.",
            "review": review_doc,
        }), 201

    except Exception as e:
        logging.exception("Error creating public review")
        return jsonify({"error": "Failed to submit review", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Unified Findings Endpoint
# ---------------------------------------------------------------------------
@general_bp.route("/findings", methods=["GET"])
def get_unified_findings():
    """Get all audit findings for both Governor and MP leaders in a unified format."""
    try:
        db = get_db()

        leader_type = request.args.get('leader_type')
        constituency_slug = request.args.get('constituency_slug')
        finding_type = request.args.get('finding_type')
        page = _int_arg('page', 1)
        limit = _int_arg('limit', 10, maximum=100)
        skip = (page - 1) * limit

        if constituency_slug and not leader_type:
            leader_type = "constituency"

        findings = []

        if leader_type != "governor":
            query = {}
            if constituency_slug:
                query["constituency_slug"] = constituency_slug
            if finding_type:
                query["finding_type"] = finding_type

            for f in db.audit_findings.find(query):
                findings.append({
                    "_id": str(f["_id"]),
                    "leader_type": "constituency",
                    "leader_id": f.get("constituency_slug", ""),
                    "leader_name": f.get("mp_name", ""),
                    "constituency": f.get("constituency", ""),
                    "financial_year": f.get("fy_reviewed", ""),
                    "amount_flagged_kshm": 0,
                    "severity": "",
                    "finding_type": f.get("finding_type", ""),
                    "misappropriation_notes": "",
                    "recommendation": "",
                    "note": f.get("note") or f.get("finding", ""),
                    "fy_reviewed": f.get("fy_reviewed", ""),
                    "amount_at_risk": f.get("amount_at_risk", ""),
                    "county": f.get("county", ""),
                    "county_code": f.get("county_code", ""),
                })

        if leader_type != "constituency":
            query = {}
            if finding_type:
                query["finding_type"] = "correct" if finding_type == "correct_appropriation" else finding_type

            for f in db.county_audit_findings.find(query):
                findings.append({
                    "_id": str(f["_id"]),
                    "leader_type": "governor",
                    "leader_id": f.get("governor", ""),
                    "leader_name": f.get("governor", ""),
                    "category": f.get("category", ""),
                    "constituency": "",
                    "financial_year": f.get("financial_year", ""),
                    "amount_flagged_kshm": f.get("amount_flagged_kshm", 0),
                    "severity": f.get("severity", ""),
                    "finding_type": "misappropriation" if f.get("finding_type") == "misappropriation" else "correct_appropriation",
                    "misappropriation_notes": f.get("misappropriation_notes", ""),
                    "recommendation": f.get("recommendation", ""),
                    "note": "",
                    "fy_reviewed": "",
                    "amount_at_risk": "",
                    "county": f.get("county", ""),
                    "county_code": f.get("county_code", ""),
                })

        total = len(findings)
        return jsonify({
            "findings": findings[skip:skip + limit],
            "pagination": {
                "page": page,
                "limit": limit,
                "total": total,
                "pages": (total + limit - 1) // limit,
            },
        }), 200

    except Exception as e:
        return jsonify({"error": "Failed to retrieve unified findings", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Compare Endpoint
# ---------------------------------------------------------------------------
@general_bp.route("/compare", methods=["GET"])
def compare_leaders():
    """Compare two leaders (governor or constituency MPs)."""
    try:
        db = get_db()

        leader1_type = request.args.get('leader1_type', 'governor')
        leader1_id = request.args.get('leader1_id')
        leader2_type = request.args.get('leader2_type', 'constituency')
        leader2_id = request.args.get('leader2_id')
        metrics_param = request.args.get('metrics', 'financial,audit,performance')
        metrics = [m.strip() for m in metrics_param.split(',') if m.strip()] or ['financial', 'audit', 'performance']

        if not leader1_id or not leader2_id:
            return jsonify({"error": "Both leader1_id and leader2_id are required"}), 400

        loaders = {"governor": get_governor_data, "constituency": get_constituency_data}
        for label, ltype in (("leader1_type", leader1_type), ("leader2_type", leader2_type)):
            if ltype not in loaders:
                return jsonify({"error": f"Invalid {label}. Must be 'governor' or 'constituency'"}), 400

        leader1_data = loaders[leader1_type](db, leader1_id)
        if not leader1_data:
            return jsonify({"error": f"Leader 1 not found: {leader1_id}"}), 404

        leader2_data = loaders[leader2_type](db, leader2_id)
        if not leader2_data:
            return jsonify({"error": f"Leader 2 not found: {leader2_id}"}), 404

        leader1_metrics = calculate_leader_metrics(db, leader1_data, leader1_type, metrics)
        leader2_metrics = calculate_leader_metrics(db, leader2_data, leader2_type, metrics)

        comparison = {
            "leader1": {"type": leader1_type, "id": leader1_id, "name": leader1_data.get("name", ""), "metrics": leader1_metrics},
            "leader2": {"type": leader2_type, "id": leader2_id, "name": leader2_data.get("name", ""), "metrics": leader2_metrics},
        }

        difference = {}
        winner_scores = {"leader1": 0, "leader2": 0}
        for metric in metrics:
            diff = leader1_metrics.get(metric, 0) - leader2_metrics.get(metric, 0)
            difference[metric] = diff
            if diff > 0:
                winner_scores["leader1"] += 1
            elif diff < 0:
                winner_scores["leader2"] += 1

        if winner_scores["leader1"] > winner_scores["leader2"]:
            winner = "leader1"
        elif winner_scores["leader2"] > winner_scores["leader1"]:
            winner = "leader2"
        else:
            winner = "tie"

        comparison["difference"] = difference
        comparison["winner"] = winner

        return jsonify({"comparison": comparison}), 200

    except Exception as e:
        return jsonify({"error": "Failed to compare leaders", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Admin Dashboard Endpoints (Fast & Lightweight — Never Loads PyTorch)
# ---------------------------------------------------------------------------
@general_bp.route("/admin/summary", methods=["GET"])
def admin_summary():
    """Get admin dashboard summary statistics quickly without loading PyTorch."""
    try:
        db = get_db()

        nyeri_constituency_slugs = [
            c.get("slug")
            for c in db.constituencies.find(
                {"slug": {"$in": list(NYERI_CONSTITUENCIES)}},
                {"slug": 1},
            )
            if c.get("slug")
        ]
        total_constituencies = len(set(nyeri_constituency_slugs)) or db.constituencies.count_documents({})

        governor_names = [
            g.get("name")
            for g in db.county_leaders.find({}, {"name": 1})
            if g.get("name")
        ]
        total_governors = len(set(governor_names)) or db.county_leaders.count_documents({})

        mp_slugs = [
            m.get("constituency_slug")
            for m in db.mps.find(
                {"constituency_slug": {"$in": list(NYERI_CONSTITUENCIES)}},
                {"constituency_slug": 1},
            )
            if m.get("constituency_slug")
        ]
        total_mps = len(set(mp_slugs))

        total_allocations = db.allocations.count_documents({})
        total_audit_findings = (
            db.audit_findings.count_documents({})
            + db.county_audit_findings.count_documents({})
        )

        recent_allocations = list(db.allocations.find().sort([("_id", -1)]).limit(5))
        for alloc in recent_allocations:
            alloc["_id"] = str(alloc["_id"])

        recent_findings = list(db.audit_findings.find().sort([("_id", -1)]).limit(5))
        for finding in recent_findings:
            finding["_id"] = str(finding["_id"])

        recent_governor_findings = list(db.county_audit_findings.find().sort([("_id", -1)]).limit(5))
        for finding in recent_governor_findings:
            finding["_id"] = str(finding["_id"])

        flagged_findings = db.audit_findings.count_documents({"finding_type": "misappropriation"})
        validation_status = "Attention needed" if flagged_findings > 0 else "No issues flagged"

        gnn_meta = _read_gnn_status_lightweight()
        if not gnn_meta.get("model_available"):
            model_status = "Not available"
            last_trained = None
        else:
            model_status = "Trained" if gnn_meta.get("is_trained") else "Not trained"
            trained_at = gnn_meta.get("trained_at")
            last_trained = trained_at[:10] if isinstance(trained_at, str) and len(trained_at) >= 10 else None

        return jsonify({
            "success": True,
            "data": {
                "total_constituencies": total_constituencies,
                "total_governors": total_governors,
                "total_mps": total_mps,
                "total_allocations": total_allocations,
                "total_audit_findings": total_audit_findings,
                "flagged_findings": flagged_findings,
                "validation_status": validation_status,
                "model_status": model_status,
                "last_trained": last_trained,
                "recent_allocations": recent_allocations,
                "recent_findings": recent_findings,
                "recent_governor_findings": recent_governor_findings,
            },
        }), 200

    except Exception as e:
        logging.exception("Error fetching admin summary")
        return jsonify({"error": "Failed to fetch admin summary", "details": str(e)}), 500


@general_bp.route("/anomalies", methods=["GET"])
def get_anomalies():
    """Get detected anomalies from audit data."""
    try:
        db = get_db()

        constituency_slug = request.args.get('constituency_slug')
        leader_type = request.args.get('leader_type')
        limit = _int_arg('limit', 50, maximum=500)

        anomalies = []

        if leader_type != "governor":
            query = {"finding_type": "misappropriation"}
            if constituency_slug:
                query["constituency_slug"] = constituency_slug

            for finding in db.audit_findings.find(query).limit(limit):
                anomalies.append({
                    "_id": str(finding["_id"]),
                    "type": "constituency",
                    "constituency_slug": finding.get("constituency_slug"),
                    "finding_type": finding.get("finding_type"),
                    "note": finding.get("note") or finding.get("finding", ""),
                    "amount_at_risk": finding.get("amount_at_risk", ""),
                    "county": finding.get("county", ""),
                    "financial_year": finding.get("fy_reviewed", ""),
                    "severity": "High",
                })

        if leader_type != "constituency":
            for finding in db.county_audit_findings.find({}).limit(limit):
                anomalies.append({
                    "_id": str(finding["_id"]),
                    "type": "governor",
                    "governor_name": finding.get("governor"),
                    "finding_type": finding.get("finding_type"),
                    "misappropriation_notes": finding.get("misappropriation_notes", ""),
                    "amount_flagged_kshm": finding.get("amount_flagged_kshm", 0),
                    "severity": normalize_severity(finding.get("severity")),
                    "county": finding.get("county", ""),
                    "financial_year": finding.get("financial_year", ""),
                })

        return jsonify({"success": True, "data": anomalies, "count": len(anomalies)}), 200

    except Exception as e:
        return jsonify({"error": "Failed to fetch anomalies", "details": str(e)}), 500


@general_bp.route("/admin/import-history", methods=["GET"])
def admin_import_history():
    """Get history of data imports."""
    try:
        import_history = [
            {"id": "1", "timestamp": "2024-01-15T10:30:00Z", "data_type": "constituencies", "records_imported": 290, "status": "completed", "imported_by": "system"},
            {"id": "2", "timestamp": "2024-01-15T11:15:00Z", "data_type": "allocations", "records_imported": 1450, "status": "completed", "imported_by": "system"},
            {"id": "3", "timestamp": "2024-01-15T12:00:00Z", "data_type": "audit_findings", "records_imported": 890, "status": "completed", "imported_by": "system"},
            {"id": "4", "timestamp": "2024-01-15T12:45:00Z", "data_type": "county_leaders", "records_imported": 47, "status": "completed", "imported_by": "system"},
        ]

        return jsonify({"success": True, "data": import_history, "count": len(import_history)}), 200

    except Exception as e:
        return jsonify({"error": "Failed to fetch import history", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Admin Users Endpoints
# ---------------------------------------------------------------------------
@general_bp.route("/admin/users", methods=["GET"])
def get_admin_users():
    """Get list of admin users without redundant collection scans."""
    try:
        db = get_db()
        users = list(db.admin_users.find({}, {"_id": 0, "password_hash": 0}))

        if not users:
            default_admin = {
                "email": "karongo27@gmail.com",
                "name": "karongo27",
                "password_hash": generate_password_hash("Admin@1234"),
                "status": "Active",
                "created_at": datetime.now(timezone.utc),
                "updated_at": datetime.now(timezone.utc),
            }
            db.admin_users.insert_one(default_admin)
            users = [{
                "email": default_admin["email"],
                "name": default_admin["name"],
                "status": default_admin["status"],
                "created_at": default_admin["created_at"].isoformat(),
                "updated_at": default_admin["updated_at"].isoformat(),
            }]

        return jsonify({"success": True, "data": users, "count": len(users)}), 200

    except Exception as e:
        logging.exception("Error fetching admin users")
        return jsonify({"error": "Failed to fetch admin users", "details": str(e)}), 500


@general_bp.route("/admin/users", methods=["POST"])
def create_admin_user():
    """Create a new admin user with email and password."""
    try:
        db = get_db()
        data = request.get_json(silent=True) or {}

        email = str(data.get("email") or "").strip().lower()
        password = str(data.get("password") or "")

        if not email:
            return jsonify({"error": "Email is required"}), 400

        if not password or len(password) < 8:
            return jsonify({"error": "Password must be at least 8 characters long"}), 400

        existing = db.admin_users.find_one({"email": email})
        if existing:
            return jsonify({"error": "Admin user with this email already exists"}), 409

        name = str(data.get("name") or email.split("@")[0]).strip()

        new_user = {
            "email": email,
            "name": name,
            "password_hash": generate_password_hash(password),
            "status": "Active",
            "created_at": datetime.now(timezone.utc),
            "updated_at": datetime.now(timezone.utc),
        }
        db.admin_users.insert_one(new_user)

        safe_user = {
            "email": new_user["email"],
            "name": new_user["name"],
            "status": new_user["status"],
            "created_at": new_user["created_at"].isoformat(),
            "updated_at": new_user["updated_at"].isoformat(),
        }

        return jsonify({
            "success": True,
            "message": "Admin user created successfully",
            "data": safe_user,
        }), 201

    except Exception as e:
        logging.exception("Error creating admin user")
        return jsonify({"error": "Failed to create admin user", "details": str(e)}), 500


@general_bp.route("/admin/users/<email>", methods=["DELETE"])
def delete_admin_user(email):
    """Delete an admin user."""
    try:
        db = get_db()

        user_count = db.admin_users.count_documents({})
        if user_count <= 1:
            return jsonify({"error": "Cannot delete the last admin user"}), 400

        result = db.admin_users.delete_one({"email": email})
        if result.deleted_count == 0:
            return jsonify({"error": "Admin user not found"}), 404

        return jsonify({
            "success": True,
            "message": "Admin user deleted successfully",
        }), 200

    except Exception as e:
        logging.exception("Error deleting admin user")
        return jsonify({"error": "Failed to delete admin user", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Dataset Upload Endpoints
# ---------------------------------------------------------------------------
@general_bp.route("/dataset/upload", methods=["POST"])
def dataset_upload():
    """Upload a dataset file."""
    try:
        if 'file' not in request.files:
            return jsonify({"error": "No file provided"}), 400

        file = request.files['file']
        if file.filename == '':
            return jsonify({"error": "No file selected"}), 400

        content = file.read().decode('utf-8')
        preview_data = parse_csv_content(content)

        return jsonify({
            "success": True,
            "message": "File uploaded successfully",
            "data": {
                "filename": file.filename,
                "preview": preview_data[:10],
                "total_rows": len(preview_data),
                "columns": list(preview_data[0].keys()) if preview_data else [],
            },
        }), 200

    except Exception as e:
        logging.exception("Error uploading dataset")
        return jsonify({"error": "Failed to upload file", "details": str(e)}), 500


@general_bp.route("/dataset/preview", methods=["POST"])
def dataset_preview():
    """Preview dataset file."""
    try:
        if 'file' not in request.files:
            return jsonify({"error": "No file provided"}), 400

        file = request.files['file']
        if file.filename == '':
            return jsonify({"error": "No file selected"}), 400

        content = file.read().decode('utf-8')
        preview_data = parse_csv_content(content)

        return jsonify({
            "success": True,
            "data": {
                "preview": preview_data[:20],
                "total_rows": len(preview_data),
                "columns": list(preview_data[0].keys()) if preview_data else [],
            },
        }), 200

    except Exception as e:
        logging.exception("Error previewing dataset")
        return jsonify({"error": "Failed to preview file", "details": str(e)}), 500


@general_bp.route("/dataset/validate", methods=["POST"])
def dataset_validate():
    """Validate dataset file against schema."""
    try:
        if 'file' not in request.files:
            return jsonify({"error": "No file provided"}), 400

        file = request.files['file']
        dataset_type = request.form.get('dataset_type')

        if not dataset_type:
            return jsonify({"error": "Dataset type is required"}), 400

        content = file.read().decode('utf-8')
        rows = parse_csv_content(content)

        required_columns = {
            'constituencies': ['name', 'slug', 'county'],
            'allocations': ['constituency_slug', 'financial_year', 'amount_kshm'],
            'audit_findings': ['constituency_slug', 'financial_year', 'finding_type', 'note'],
            'departmental_spending': ['department', 'financial_year', 'approved_budget_kshm', 'absorption_rate'],
        }

        errors = []
        warnings = []

        if dataset_type in required_columns:
            required = required_columns[dataset_type]
            if rows:
                headers = list(rows[0].keys())
                for req in required:
                    if req not in headers:
                        errors.append({
                            "type": "Missing column",
                            "record": req,
                            "detail": f"Required column '{req}' not found in CSV",
                        })

        for i, row in enumerate(rows):
            if dataset_type in required_columns:
                for req in required_columns[dataset_type]:
                    if req in row and (not row[req] or row[req].strip() == ''):
                        warnings.append({
                            "type": "Empty required field",
                            "record": f"Row {i+1}",
                            "detail": f"'{req}' is empty",
                        })

        return jsonify({
            "success": True,
            "data": {
                "passed": len(rows) - len(errors),
                "warnings": warnings,
                "errors": errors,
            },
        }), 200

    except Exception as e:
        logging.exception("Error validating dataset")
        return jsonify({"error": "Failed to validate file", "details": str(e)}), 500


@general_bp.route("/dataset/import", methods=["POST"])
def dataset_import():
    """Import dataset into database."""
    try:
        if 'file' not in request.files:
            return jsonify({"error": "No file provided"}), 400

        file = request.files['file']
        dataset_type = request.form.get('dataset_type')
        county = request.form.get('county')
        financial_year = request.form.get('financial_year')

        if not dataset_type:
            return jsonify({"error": "Dataset type is required"}), 400

        content = file.read().decode('utf-8')
        rows = parse_csv_content(content)

        db = get_db()
        imported_count = 0
        errors = []

        if dataset_type == 'constituencies':
            for i, row in enumerate(rows):
                try:
                    existing = db.constituencies.find_one({"slug": row.get('slug')})
                    if existing:
                        errors.append(f"Row {i+1}: Constituency with slug '{row.get('slug')}' already exists")
                        continue

                    doc = {
                        "name": row.get('name'),
                        "slug": row.get('slug'),
                        "county": row.get('county', county),
                        "created_at": datetime.now(timezone.utc),
                        "updated_at": datetime.now(timezone.utc),
                    }
                    db.constituencies.insert_one(doc)
                    imported_count += 1
                except Exception as e:
                    errors.append(f"Row {i+1}: {str(e)}")

        elif dataset_type == 'allocations':
            for i, row in enumerate(rows):
                try:
                    doc = {
                        "constituency_slug": row.get('constituency_slug'),
                        "financial_year": row.get('financial_year', financial_year),
                        "amount_kshm": float(row.get('amount_kshm') or 0),
                        "county": row.get('county', county or 'Nyeri'),
                        "county_code": NYERI_COUNTY_CODE,
                        "created_at": datetime.now(timezone.utc),
                        "updated_at": datetime.now(timezone.utc),
                    }
                    db.allocations.insert_one(doc)
                    imported_count += 1
                except Exception as e:
                    errors.append(f"Row {i+1}: {str(e)}")

        elif dataset_type == 'audit_findings':
            for i, row in enumerate(rows):
                try:
                    doc = {
                        "constituency_slug": row.get('constituency_slug'),
                        "fy_reviewed": row.get('financial_year', financial_year),
                        "finding_type": row.get('finding_type'),
                        "note": row.get('note', ''),
                        "county": row.get('county', county or 'Nyeri'),
                        "county_code": NYERI_COUNTY_CODE,
                        "created_at": datetime.now(timezone.utc),
                        "updated_at": datetime.now(timezone.utc),
                    }
                    db.audit_findings.insert_one(doc)
                    imported_count += 1
                except Exception as e:
                    errors.append(f"Row {i+1}: {str(e)}")

        elif dataset_type == 'departmental_spending':
            for i, row in enumerate(rows):
                try:
                    doc = {
                        "department": row.get('department'),
                        "financial_year": row.get('financial_year', financial_year),
                        "approved_budget_kshm": float(row.get('approved_budget_kshm') or 0),
                        "absorption_rate": float(row.get('absorption_rate') or 0),
                        "county": row.get('county', county or 'Nyeri'),
                        "county_code": NYERI_COUNTY_CODE,
                        "created_at": datetime.now(timezone.utc),
                        "updated_at": datetime.now(timezone.utc),
                    }
                    db.department_absorption.insert_one(doc)
                    imported_count += 1
                except Exception as e:
                    errors.append(f"Row {i+1}: {str(e)}")

        return jsonify({
            "success": True,
            "recordsImported": imported_count,
            "errors": errors,
        }), 200

    except Exception as e:
        logging.exception("Error importing dataset")
        return jsonify({"error": "Failed to import file", "details": str(e)}), 500
