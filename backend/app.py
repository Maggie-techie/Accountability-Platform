import os
from flask import Flask, jsonify, request, make_response
from flask_cors import CORS
from flask_jwt_extended import JWTManager
from dotenv import load_dotenv

load_dotenv()

# api blueprints
from api.general import general_bp, admin_pdfs_bp
from api.reports import reports_bp
from api.auth import auth_bp
from api.constituency import constituency_bp
from api.governors import governor_bp
from api.ai_engine import ai_bp
from api.ai_engine.core.auth import init_ai_auth_and_rate_limiting


def _get_allowed_origins() -> list[str]:
    defaults = ["http://localhost:5173", "http://127.0.0.1:5173"]
    extra_origins = []

    frontend_url = os.getenv("FRONTEND_URL", "").strip()
    if frontend_url:
        extra_origins.append(frontend_url.rstrip("/"))

    cors_origins = os.getenv("CORS_ORIGINS", "").strip()
    if cors_origins:
        for origin in cors_origins.split(","):
            cleaned = origin.strip().rstrip("/")
            if cleaned:
                extra_origins.append(cleaned)

    # Preserve order while deduplicating
    return list(dict.fromkeys(extra_origins + defaults))


def create_app() -> Flask:
    app = Flask(__name__)
    app.url_map.strict_slashes = False

    is_prod = os.getenv("FLASK_ENV") == "production" or os.getenv("RENDER") == "true"

    app.config["MONGODB_URI"] = os.getenv("MONGODB_URI")
    app.config["JWT_SECRET_KEY"] = os.getenv("JWT_SECRET_KEY", "dev-secret-change-in-prod")
    app.config["JWT_ACCESS_TOKEN_EXPIRES"] = False
    app.config["OLLAMA_HOST"] = os.getenv("OLLAMA_HOST", "http://localhost:11434")
    app.config["OLLAMA_MODEL"] = os.getenv("OLLAMA_MODEL", "qwen")

    allowed_origins = _get_allowed_origins()

    # Configure CORS explicitly for all API routes, methods, and Authorization headers
    CORS(
        app,
        resources={r"/api/*": {"origins": allowed_origins}},
        methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization"],
        supports_credentials=True,
    )

    @app.before_request
    def handle_preflight():
        if request.method == "OPTIONS":
            origin = request.headers.get("Origin", "").strip().rstrip("/")
            resp = make_response("", 204)
            if origin in allowed_origins:
                resp.headers["Access-Control-Allow-Origin"] = origin
                resp.headers["Access-Control-Allow-Credentials"] = "true"
                resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
                resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
                resp.headers["Access-Control-Max-Age"] = "86400"
                resp.headers["Vary"] = "Origin"
            return resp

    @app.after_request
    def attach_cors_headers(response):
        origin = request.headers.get("Origin", "").strip().rstrip("/")
        if origin in allowed_origins and "Access-Control-Allow-Origin" not in response.headers:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
            response.headers["Vary"] = "Origin"
        return response

    # Extensions
    JWTManager(app)

    # Blueprints
    app.register_blueprint(auth_bp, url_prefix="/api/auth")
    app.register_blueprint(governor_bp, url_prefix="/api/governor")
    app.register_blueprint(constituency_bp, url_prefix="/api/constituency")
    app.register_blueprint(ai_bp, url_prefix="/api/ai")
    app.register_blueprint(general_bp, url_prefix="/api")
    app.register_blueprint(admin_pdfs_bp, url_prefix="/api/admin")
    app.register_blueprint(reports_bp, url_prefix="/api/reports")

    # Initialize AI Engine auth and rate limiting
    init_ai_auth_and_rate_limiting(app, ai_bp)

    # Error handlers
    @app.errorhandler(404)
    def not_found(e):
        return jsonify({"error": "not found"}), 404

    @app.errorhandler(500)
    def server_error(e):
        payload = {"error": "internal server error"}
        if not is_prod:
            payload["detail"] = str(e)
        return jsonify(payload), 500

    @app.route("/")
    def root():
        return jsonify({"message": "Welcome to the Accountability API"})

    @app.route("/health")
    def health():
        return jsonify({"status": "ok", "service": "Accountability"})

    return app


app = create_app()

if __name__ == "__main__":
    port = int(os.getenv("PORT", 5000))
    debug_mode = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    app.run(host="0.0.0.0", port=port, debug=debug_mode)
