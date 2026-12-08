from datetime import datetime, timezone
from flask import Blueprint, request, jsonify
from werkzeug.security import generate_password_hash
from api.database.connection import get_db
import gc
import logging
import os
import sys
import threading

# Add the ml_models directory to the path
_ML_MODELS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "ml_models"))
if _ML_MODELS_DIR not in sys.path:
    sys.path.append(_ML_MODELS_DIR)

general_bp = Blueprint("general", __name__)

# Prevents two training runs from overlapping (e.g. a double click)
_train_lock = threading.Lock()

ALLOWED_REVIEW_CATEGORIES = {
    "General Experience",
    "Data Accuracy",
    "Bug / Technical",
    "Feature Suggestion",
}


def _load_gnn_detector():
    """Lazy-load and return the GNN detector only when an anomaly/training route runs."""
    try:
        from ml_models.gnn_anomaly_detector import get_gnn_detector
        return get_gnn_detector(), None
    except Exception as e:
        logging.warning(f"GNN anomaly detector not available: {e}")
        return None, str(e)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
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


# ---------------------------------------------------------------------------
# Public Visitor Reviews & Platform Feedback Endpoints
# ---------------------------------------------------------------------------
@general_bp.route("/reviews", methods=["GET"])
def get_public_reviews():
    """Retrieve public visitor reviews with summary rating metrics."""
    try:
        db = get_db()
        category = request.args.get("category")
        constituency_slug = request.args.get("constituency_slug")
        page = _int_arg("page", 1)
        limit = _int_arg("limit", 12, maximum=50)
        skip = (page - 1) * limit

        query = {"status": "approved"}
        if category and category != "All":
            query["category"] = category
        if constituency_slug and constituency_slug != "All":
            query["constituency_slug"] = constituency_slug

        cursor = db.user_reviews.find(query).sort([("created_at", -1)]).skip(skip).limit(limit)
        reviews = []
        for doc in cursor:
            doc["_id"] = str(doc["_id"])
            if isinstance(doc.get("created_at"), datetime):
                doc["created_at"] = doc["created_at"].isoformat()
            reviews.append(doc)

        total = db.user_reviews.count_documents(query)

        pipeline = [
            {"$match": {"status": "approved"}},
            {
                "$group": {
                    "_id": None,
                    "avg_rating": {"$avg": "$rating"},
                    "total_reviews": {"$sum": 1},
                }
            },
        ]
        stats_res = list(db.user_reviews.aggregate(pipeline))
        stats = {
            "average_rating": round(stats_res[0]["avg_rating"], 1) if stats_res else 0.0,
            "total_reviews": stats_res[0]["total_reviews"] if stats_res else 0,
        }

        return jsonify({
            "success": True,
            "reviews": reviews,
            "stats": stats,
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
    """Allow any visitor to submit a public review/message about the platform."""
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
        category = str(data.get("category", "General Experience")).strip()
        if category not in ALLOWED_REVIEW_CATEGORIES:
            category = "General Experience"

        constituency_slug = str(data.get("constituency_slug", "")).strip()

        review_doc = {
            "author_name": author_name,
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
            "message": "Thank you! Your feedback has been published.",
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
    """
    Get all audit findings for both Governor and MP leaders in a unified format.
    Query parameters:
- leader_type: governor / constituency
- constituency_slug: filter constituency findings (implies leader_type=constituency)
- finding_type: misappropriation / correct_appropriation
- page (default 1), limit (default 10, max 100)
    """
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
    """
    Compare two leaders (governor or constituency MPs).
    Query parameters: leader1_type, leader1_id, leader2_type, leader2_id, metrics
    (governor id = governor name, constituency id = slug).
    """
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
# Admin Dashboard Endpoints
# ---------------------------------------------------------------------------
@general_bp.route("/admin/summary", methods=["GET"])
def admin_summary():
    """Get admin dashboard summary statistics"""
    detector = None
    try:
        db = get_db()

        total_constituencies = db.constituencies.count_documents({})
        total_governors = db.county_leaders.count_documents({})
        total_mps = db.mps.count_documents({})
        total_allocations = db.allocations.count_documents({})
        total_audit_findings = db.audit_findings.count_documents({}) + db.county_audit_findings.count_documents({})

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

        model_status, last_trained = "Not available", None
        detector, err = _load_gnn_detector()
        if detector is not None:
            try:
                model_status = "Trained" if detector.is_trained else "Not trained"
                last_trained = detector.trained_at[:10] if detector.trained_at else None
            except Exception as e:
                logging.warning(f"Could not read GNN status for summary: {e}")
        elif err:
            logging.warning(f"GNN detector unavailable in admin_summary: {err}")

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
        return jsonify({"error": "Failed to fetch admin summary", "details": str(e)}), 500
    finally:
        del detector
        gc.collect()


@general_bp.route("/anomalies", methods=["GET"])
def get_anomalies():
    """
    Get detected anomalies from audit data.
    Constituency: only 'misappropriation' findings count as anomalies (positive
    'correct_appropriation' findings are not anomalies) and are rated High.
    Governor: every finding, with its free-text severity mapped to High/Medium/Low.
    """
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
    """Get history of data imports (mock data until an imports collection exists)"""
    try:
        get_db()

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
    """Get list of admin users"""
    try:
        db = get_db()

        if 'admin_users' not in db.list_collection_names():
            db.create_collection('admin_users')
            default_admin = {
                "email": "karongo27@gmail.com",
                "name": "karongo27",
                "password_hash": generate_password_hash("Admin@1234"),
                "status": "Active",
                "created_at": datetime.utcnow(),
                "updated_at": datetime.utcnow()
            }
            db.admin_users.insert_one(default_admin)

        users = list(db.admin_users.find({}, {"_id": 0, "password_hash": 0}))
        return jsonify({"success": True, "data": users, "count": len(users)}), 200

    except Exception as e:
        logging.exception("Error fetching admin users")
        return jsonify({"error": "Failed to fetch admin users", "details": str(e)}), 500


@general_bp.route("/admin/users", methods=["POST"])
def create_admin_user():
    """Create a new admin user with email and password"""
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
            "created_at": datetime.utcnow(),
            "updated_at": datetime.utcnow()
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
            "data": safe_user
        }), 201

    except Exception as e:
        logging.exception("Error creating admin user")
        return jsonify({"error": "Failed to create admin user", "details": str(e)}), 500


@general_bp.route("/admin/users/<email>", methods=["DELETE"])
def delete_admin_user(email):
    """Delete an admin user"""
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
            "message": "Admin user deleted successfully"
        }), 200

    except Exception as e:
        logging.exception("Error deleting admin user")
        return jsonify({"error": "Failed to delete admin user", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# Dataset Upload Endpoints
# ---------------------------------------------------------------------------
def parse_csv_content(content):
    """Parse CSV content into list of dicts"""
    import csv
    import io
    reader = csv.DictReader(io.StringIO(content))
    return list(reader)


@general_bp.route("/dataset/upload", methods=["POST"])
def dataset_upload():
    """Upload a dataset file"""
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
                "columns": list(preview_data[0].keys()) if preview_data else []
            }
        }), 200

    except Exception as e:
        logging.exception("Error uploading dataset")
        return jsonify({"error": "Failed to upload file", "details": str(e)}), 500


@general_bp.route("/dataset/preview", methods=["POST"])
def dataset_preview():
    """Preview dataset file"""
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
                "columns": list(preview_data[0].keys()) if preview_data else []
            }
        }), 200

    except Exception as e:
        logging.exception("Error previewing dataset")
        return jsonify({"error": "Failed to preview file", "details": str(e)}), 500


@general_bp.route("/dataset/validate", methods=["POST"])
def dataset_validate():
    """Validate dataset file against schema"""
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

        required_columns = {
            'constituencies': ['name', 'slug', 'county'],
            'allocations': ['constituency_slug', 'financial_year', 'amount_kshm'],
            'audit_findings': ['constituency_slug', 'financial_year', 'finding_type', 'note'],
            'departmental_spending': ['department', 'financial_year', 'approved_budget_kshm', 'absorption_rate']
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
                            "detail": f"Required column '{req}' not found in CSV"
                        })

        for i, row in enumerate(rows):
            if dataset_type in required_columns:
                for req in required_columns[dataset_type]:
                    if req in row and (not row[req] or row[req].strip() == ''):
                        warnings.append({
                            "type": "Empty required field",
                            "record": f"Row {i+1}",
                            "detail": f"'{req}' is empty"
                        })

        return jsonify({
            "success": True,
            "data": {
                "passed": len(rows) - len(errors),
                "warnings": warnings,
                "errors": errors
            }
        }), 200

    except Exception as e:
        logging.exception("Error validating dataset")
        return jsonify({"error": "Failed to validate file", "details": str(e)}), 500


@general_bp.route("/dataset/import", methods=["POST"])
def dataset_import():
    """Import dataset into database"""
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
                        "created_at": datetime.utcnow(),
                        "updated_at": datetime.utcnow()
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
                        "amount_kshm": float(row.get('amount_kshm', 0)),
                        "created_at": datetime.utcnow(),
                        "updated_at": datetime.utcnow()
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
                        "financial_year": row.get('financial_year', financial_year),
                        "finding_type": row.get('finding_type'),
                        "note": row.get('note', ''),
                        "amount_at_risk": row.get('amount_at_risk', ''),
                        "fy_reviewed": row.get('financial_year', financial_year),
                        "county": county,
                        "created_at": datetime.utcnow(),
                        "updated_at": datetime.utcnow()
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
                        "approved_budget_kshm": float(row.get('approved_budget_kshm', 0)),
                        "absorption_rate": float(row.get('absorption_rate', 0)),
                        "status": "On Track" if float(row.get('absorption_rate', 0)) >= 80 else "Behind",
                        "created_at": datetime.utcnow(),
                        "updated_at": datetime.utcnow()
                    }
                    db.department_absorption.insert_one(doc)
                    imported_count += 1
                except Exception as e:
                    errors.append(f"Row {i+1}: {str(e)}")

        return jsonify({
            "success": True,
            "message": f"Import completed. {imported_count} records imported.",
            "data": {
                "records_imported": imported_count,
                "errors": errors
            }
        }), 200

    except Exception as e:
        logging.exception("Error importing dataset")
        return jsonify({"error": "Failed to import file", "details": str(e)}), 500


# ---------------------------------------------------------------------------
# GNN-based Anomaly Detection Endpoints
# ---------------------------------------------------------------------------
@general_bp.route("/anomalies/gnn/train", methods=["POST"])
def train_gnn_anomaly_model():
    """Train the GNN-based anomaly detection model"""
    if not _train_lock.acquire(blocking=False):
        return jsonify({"error": "Training is already in progress"}), 409

    detector = None
    try:
        detector, err = _load_gnn_detector()
        if detector is None:
            return jsonify({"error": f"GNN anomaly detection is not available: {err or 'Required dependencies are missing.'}"}), 503

        db = get_db()
        result = detector.train(db)

        if result["status"] == "success":
            return jsonify({
                "success": True,
                "message": "GNN anomaly detection model trained successfully",
                "data": result,
            }), 200

        return jsonify({"error": "Failed to train GNN model", "details": result}), 500

    except Exception as e:
        logging.exception("Error in GNN model training")
        return jsonify({"error": "Internal server error", "details": str(e)}), 500
    finally:
        del detector
        gc.collect()
        _train_lock.release()


@general_bp.route("/anomalies/gnn/detect", methods=["GET"])
def detect_gnn_anomalies():
    """Detect anomalies using the trained GNN model and save to database"""
    detector = None
    try:
        detector, err = _load_gnn_detector()
        if detector is None:
            return jsonify({"error": f"GNN anomaly detection is not available: {err or 'Required dependencies are missing.'}"}), 503

        db = get_db()
        result = detector.detect_anomalies(db)

        if result["status"] != "success":
            return jsonify({"error": "Failed to detect anomalies with GNN model", "details": result}), 500

        anomalies_to_save = []
        for anomaly in result.get("anomalies", []):
            doc = {
                "detection_timestamp": result.get("timestamp"),
                "model_version": f"GVAE-{detector.embedding_dim}d-{detector.epochs}ep",
                "total_nodes_analyzed": result.get("total_nodes_analyzed"),
                "anomaly_rate": result.get("anomaly_rate"),
                **anomaly
            }
            anomalies_to_save.append(doc)

        if anomalies_to_save:
            db.gnn_anomalies.delete_many({})
            db.gnn_anomalies.insert_many(anomalies_to_save)
            db.gnn_anomalies.create_index([("metadata.constituency_slug", 1)])

        return jsonify({
            "success": True,
            "message": f"GNN anomaly detection completed. {len(anomalies_to_save)} anomalies saved to database.",
            "data": result,
        }), 200

    except Exception as e:
        logging.exception("Error in GNN anomaly detection")
        return jsonify({"error": "Internal server error", "details": str(e)}), 500
    finally:
        del detector
        gc.collect()


@general_bp.route("/anomalies/gnn/status", methods=["GET"])
def gnn_model_status():
    """
    Status of the GNN model. Returns 200 with model_available=False when the
    dependencies are missing, so the UI can show that state instead of an error.
    """
    detector = None
    try:
        detector, err = _load_gnn_detector()
        if detector is None:
            if err:
                logging.warning(f"GNN detector unavailable in status check: {err}")
            return jsonify({"success": True, "data": {"model_available": False, "is_trained": False}}), 200

        trained = detector.is_trained

        return jsonify({
            "success": True,
            "data": {
                "model_available": True,
                "is_trained": trained,
                "trained_at": detector.trained_at,
                "num_nodes": detector.num_nodes,
                "num_edges": detector.num_edges,
                "val_auc": detector.val_auc,
                "epochs": detector.epochs,
                "final_loss": detector.train_losses[-1] if detector.train_losses else None,
                "model_parameters": {
                    "input_dim": detector.input_dim,
                    "hidden_dim": detector.hidden_dim,
                    "embedding_dim": detector.embedding_dim,
                } if trained else None,
                "history": list(reversed(detector.training_history)),
            },
        }), 200

    except Exception as e:
        logging.exception("Error getting GNN model status")
        return jsonify({"error": "Internal server error", "details": str(e)}), 500
    finally:
        del detector
        gc.collect()


# ---------------------------------------------------------------------------
# Comparison helpers
# ---------------------------------------------------------------------------
def get_governor_data(db, governor_name):
    """Get governor data for comparison"""
    profile = db.county_leaders.find_one({"governor": governor_name}, {"_id": 0})
    if not profile:
        return None

    finances = list(db.county_finances.find({"governor": governor_name}))
    total_revenue = sum(f.get("amount_kshb", 0) for f in finances)

    audit_count = db.county_audit_findings.count_documents({"governor": governor_name})

    depts = list(db.department_absorption.find({}))
    avg_absorption = sum(d.get("absorption_rate", 0) for d in depts) / len(depts) if depts else 0

    return {
        "name": profile.get("name") or profile.get("governor", ""),
        "total_revenue": total_revenue,
        "audit_count": audit_count,
        "avg_absorption": avg_absorption,
        "role": profile.get("role", ""),
        "tenure": profile.get("tenure", ""),
        "party": profile.get("party", ""),
        "county": profile.get("county", ""),
        "county_code": profile.get("county_code", ""),
    }


def get_constituency_data(db, constituency_slug):
    """Get constituency data for comparison"""
    constituency = db.constituencies.find_one({"slug": constituency_slug}, {"_id": 0})
    if not constituency:
        return None

    allocations = list(db.allocations.find({"constituency_slug": constituency_slug}))
    total_allocations = sum(a.get("amount_kshm", 0) for a in allocations)

    audit_count = db.audit_findings.count_documents({"constituency_slug": constituency_slug})

    mp = db.mps.find_one({"constituency_slug": constituency_slug}, {"_id": 0})

    return {
        "name": constituency.get("name", ""),
        "total_allocations": total_allocations,
        "audit_count": audit_count,
        "mp_name": (mp.get("name") or mp.get("mp_name", "")) if mp else "",
        "mp_party": mp.get("party", "") if mp else "",
        "mp_tenure": mp.get("tenure", "") if mp else "",
        "oag_opinion": constituency.get("oag_opinion", ""),
        "audit_status": constituency.get("audit_status", ""),
        "county": constituency.get("county", ""),
        "county_code": constituency.get("county_code", ""),
    }


def calculate_leader_metrics(db, leader_data, leader_type, metrics):
    """Calculate 0-100 metrics for a leader based on their data"""
    metrics_dict = {}

    if "audit" in metrics:
        metrics_dict["audit"] = max(0, 100 - leader_data.get("audit_count", 0) * 10)

    if leader_type == "governor":
        if "financial" in metrics:
            metrics_dict["financial"] = min(leader_data.get("total_revenue", 0) / 10.0 * 100, 100)

        if "performance" in metrics:
            metrics_dict["performance"] = min(leader_data.get("avg_absorption", 0), 100)

    else:
        if "financial" in metrics:
            metrics_dict["financial"] = min(leader_data.get("total_allocations", 0) / 500.0 * 100, 100)

        if "performance" in metrics:
            opinion_scores = {"Unqualified": 90, "Unqualified*": 85, "Qualified": 60, "Adverse": 30}
            opinion_score = opinion_scores.get(leader_data.get("oag_opinion", ""), 50)

            status_scores = {"Clean": 20, "Concerning": 0, "Unknown": 0}
            status_score = status_scores.get(leader_data.get("audit_status", ""), 0)

            metrics_dict["performance"] = min(opinion_score + status_score, 100)

    return metrics_dict