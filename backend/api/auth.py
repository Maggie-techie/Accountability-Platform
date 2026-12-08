import os
import re
import requests
from dotenv import load_dotenv
from flask import Blueprint, request, current_app, jsonify
from flask_jwt_extended import jwt_required, create_access_token, get_jwt_identity
from itsdangerous import URLSafeTimedSerializer, SignatureExpired, BadSignature
from werkzeug.security import generate_password_hash, check_password_hash

load_dotenv()

auth_bp = Blueprint("auth", __name__)


def _get_serializer():
    secret = (
        current_app.config.get("SECRET_KEY")
        or current_app.config.get("JWT_SECRET_KEY")
        or os.getenv("SECRET_KEY")
        or os.getenv("JWT_SECRET_KEY")
        or "nyeri-accountability-secret"
    )
    return URLSafeTimedSerializer(secret)


def _send_reset_email(to_email, reset_url):
    resend_api_key = os.getenv("RESEND_API_KEY", "").strip()
    mail_from = (
        os.getenv("MAIL_FROM", "").strip()
        or os.getenv("SMTP_FROM", "").strip()
        or "onboarding@resend.dev"
    )

    subject = "Nyeri Accountability Platform — Admin Password Reset"
    text_body = (
        f"Hello,\n\n"
        f"A password reset was requested for your Nyeri Accountability Platform admin account.\n\n"
        f"Click the link below to set a new password (this link expires in 30 minutes):\n"
        f"{reset_url}\n\n"
        f"If you did not request a password reset, you can safely ignore this email."
    )

    if not resend_api_key:
        print(
            f"\n[DEV PASSWORD RESET LINK — Set RESEND_API_KEY in env to send real emails]\n"
            f"To: {to_email}\n"
            f"Reset URL: {reset_url}\n"
        )
        return

    response = requests.post(
        "https://api.resend.com/emails",
        headers={
            "Authorization": f"Bearer {resend_api_key}",
            "Content-Type": "application/json",
        },
        json={
            "from": mail_from,
            "to": [to_email],
            "subject": subject,
            "text": text_body,
        },
        timeout=15,
    )
    response.raise_for_status()
    print(f"[RESEND SENT] Password reset email delivered to {to_email}")


@auth_bp.route("/", methods=["POST"])
def login():
    try:
        body = request.get_json(silent=True) or {}
        identifier = (body.get("email") or body.get("admin_name") or "").strip()
        password = (body.get("password") or "").strip()

        if not identifier:
            return jsonify({"error": "Email or admin name is required"}), 400

        if not password:
            return jsonify({"error": "Password is required"}), 400

        from api.database.connection import get_db
        db = get_db()

        lower_id = identifier.lower()
        escaped = re.escape(identifier)
        admin_user = db.admin_users.find_one({
            "$or": [
                {"email": lower_id},
                {"email": {"$regex": f"^{escaped}$", "$options": "i"}},
                {"name": {"$regex": f"^{escaped}$", "$options": "i"}},
            ]
        })

        if not admin_user:
            return jsonify({"error": "Invalid email or password"}), 401

        if admin_user.get("status") == "Inactive":
            return jsonify({"error": "Admin account is inactive"}), 403

        stored_hash = admin_user.get("password_hash")
        if not stored_hash or not check_password_hash(stored_hash, password):
            return jsonify({"error": "Invalid email or password"}), 401

        canonical_email = admin_user.get("email", lower_id)
        display_name = admin_user.get("name") or canonical_email.split("@")[0]

        token = create_access_token(identity=canonical_email)

        return jsonify({
            "access_token": token,
            "token": token,
            "admin": canonical_email,
            "email": canonical_email,
            "name": display_name,
        }), 200

    except Exception as e:
        print(f"[LOGIN ERROR] {e}")
        return jsonify({"error": "Login failed due to a server error"}), 500


@auth_bp.route("/forgot-password", methods=["POST"])
def forgot_password():
    """Generate a signed password reset token and email the reset link to the admin"""
    try:
        body = request.get_json(silent=True) or {}
        email = body.get("email", "").strip().lower()

        if not email:
            return jsonify({"error": "Email address is required"}), 400

        from api.database.connection import get_db
        db = get_db()

        escaped = re.escape(email)
        admin_user = db.admin_users.find_one({"email": {"$regex": f"^{escaped}$", "$options": "i"}})

        if not admin_user:
            print(f"[FORGOT PASSWORD] No admin record found in db.admin_users for: {email}")
        elif admin_user.get("status") == "Inactive":
            print(f"[FORGOT PASSWORD] Admin account is Inactive: {email}")
        else:
            canonical_email = admin_user.get("email", email)
            token = _get_serializer().dumps(canonical_email, salt="admin-password-reset")
            frontend_url = os.getenv("FRONTEND_URL", "http://localhost:5173").rstrip("/")
            reset_url = f"{frontend_url}/admin/reset-password?token={token}"
            _send_reset_email(canonical_email, reset_url)

        return jsonify({
            "success": True,
            "message": "If an admin account exists for that email, a password reset link has been sent."
        }), 200

    except Exception as e:
        print(f"[FORGOT PASSWORD ERROR] {e}")
        return jsonify({"error": "Failed to send password reset email", "details": str(e)}), 500


@auth_bp.route("/reset-password", methods=["POST"])
def reset_password():
    """Verify the signed reset token and update the admin's password hash in admin_users"""
    try:
        body = request.get_json(silent=True) or {}
        token = body.get("token", "").strip()
        new_password = body.get("password", "").strip()

        if not token:
            return jsonify({"error": "Reset token is required"}), 400

        if len(new_password) < 8:
            return jsonify({"error": "New password must be at least 8 characters long"}), 400

        try:
            email = _get_serializer().loads(token, salt="admin-password-reset", max_age=1800)
        except SignatureExpired:
            return jsonify({"error": "This password reset link has expired. Please request a new one."}), 400
        except BadSignature:
            return jsonify({"error": "Invalid password reset link."}), 400

        from api.database.connection import get_db
        db = get_db()

        escaped = re.escape(email)
        password_hash = generate_password_hash(new_password)
        result = db.admin_users.update_one(
            {"email": {"$regex": f"^{escaped}$", "$options": "i"}},
            {"$set": {"password_hash": password_hash}}
        )

        if result.matched_count == 0:
            return jsonify({"error": "Admin account not found"}), 404

        return jsonify({
            "success": True,
            "message": "Password has been reset successfully."
        }), 200

    except Exception as e:
        return jsonify({"error": "Failed to reset password", "details": str(e)}), 500


@auth_bp.route("/me", methods=["GET"])
@jwt_required()
def get_current_user():
    """Get current authenticated user from JWT token"""
    try:
        identity = get_jwt_identity()

        from api.database.connection import get_db
        db = get_db()

        escaped = re.escape(identity)
        admin_user = db.admin_users.find_one({"email": {"$regex": f"^{escaped}$", "$options": "i"}})

        return jsonify({
            "success": True,
            "data": {
                "email": identity,
                "name": admin_user.get("name", "Admin") if admin_user else "Admin",
                "status": admin_user.get("status", "Active") if admin_user else "Active"
            }
        }), 200

    except Exception as e:
        return jsonify({"error": "Failed to get current user", "details": str(e)}), 500