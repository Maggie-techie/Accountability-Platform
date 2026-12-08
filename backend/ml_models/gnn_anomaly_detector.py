"""
GNN-Based Anomaly Detection Model for Public Funds Accountability

Graph Variational Autoencoder (GVAE) that embeds constituency-year and
governor-year nodes, then flags nodes whose embeddings / connectivity look
unusual compared with their peers.

All heavy ML dependencies (PyTorch, PyTorch Geometric, scikit-learn, NumPy)
are lazy-loaded inside training/detection methods so normal web requests and
admin dashboard loads do not consume ML memory or trigger container restarts.
"""

import json
import logging
import os
import re
from datetime import datetime
from typing import Any, Dict, List, Tuple

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

_SAVED_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "saved")
MODEL_PATH = os.path.join(_SAVED_DIR, "gnn_anomaly_model.pt")
STATUS_PATH = os.path.join(_SAVED_DIR, "gnn_model_status.json")

# Fallbacks used only if the database has nothing to derive these from
DEFAULT_CONSTITUENCIES = [
    {"name": "Tetu", "slug": "tetu"},
    {"name": "Kieni", "slug": "kieni"},
    {"name": "Mathira", "slug": "mathira"},
    {"name": "Othaya", "slug": "othaya"},
    {"name": "Mukurweini", "slug": "mukurweini"},
    {"name": "Nyeri Town", "slug": "nyeri_town"},
]
DEFAULT_START_YEARS = [2022, 2023, 2024]
URBAN_SLUGS = {"nyeri_town"}
NORTHERN_SLUGS = {"tetu", "kieni"}

# Matches "FY2022_23", "FY2022/23", "2022/23", "2022-23" ...
FY_RE = re.compile(r"(20\d{2})\s*[/_\-]\s*(\d{2})")
# Fields that may carry a financial year, depending on the collection
FY_KEYS = ("fy_key", "fy_display", "financial_year", "fy_reviewed", "fy", "year")
AMOUNT_RE = re.compile(r"([\d,]*\.?\d+)\s*([kKmMbB])?")


# ---------------------------------------------------------------------------
# Lazy ML Dependency Loader & Lightweight Status Metadata
# ---------------------------------------------------------------------------
def _import_ml_deps() -> Dict[str, Any]:
    """Import heavy ML packages only when training or inference actually runs."""
    import numpy as np
    import torch
    import torch.nn as torch_nn
    import torch.nn.functional as F
    from sklearn.ensemble import IsolationForest
    from sklearn.metrics import pairwise_distances
    from sklearn.preprocessing import StandardScaler
    from torch_geometric.data import Data
    from torch_geometric.nn import GCNConv, InnerProductDecoder, VGAE
    from torch_geometric.transforms import RandomLinkSplit

    return {
        "np": np,
        "torch": torch,
        "torch_nn": torch_nn,
        "F": F,
        "IsolationForest": IsolationForest,
        "pairwise_distances": pairwise_distances,
        "StandardScaler": StandardScaler,
        "Data": Data,
        "GCNConv": GCNConv,
        "InnerProductDecoder": InnerProductDecoder,
        "VGAE": VGAE,
        "RandomLinkSplit": RandomLinkSplit,
    }


def check_ml_dependencies_available() -> bool:
    """Lightweight check without importing PyTorch into memory."""
    import importlib.util

    return (
        importlib.util.find_spec("torch") is not None
        and importlib.util.find_spec("torch_geometric") is not None
        and importlib.util.find_spec("sklearn") is not None
    )


def get_gnn_status_metadata() -> Dict[str, Any]:
    """
    Read lightweight training metadata from JSON without importing PyTorch or
    loading the .pt checkpoint into memory.
    """
    available = check_ml_dependencies_available()
    default_status = {
        "model_available": available,
        "is_trained": False,
        "trained_at": None,
        "num_nodes": 0,
        "num_edges": 0,
        "val_auc": None,
        "epochs": 200,
        "final_loss": None,
        "model_parameters": None,
        "history": [],
    }

    if not os.path.exists(STATUS_PATH):
        return default_status

    try:
        with open(STATUS_PATH, "r", encoding="utf-8") as f:
            saved = json.load(f)
        default_status.update(saved)
        default_status["model_available"] = available
    except Exception as e:
        logger.warning(f"Could not read GNN status metadata: {e}")

    return default_status


def _save_gnn_status_metadata(payload: Dict[str, Any]) -> None:
    """Persist lightweight status metadata for fast dashboard/status reads."""
    try:
        os.makedirs(os.path.dirname(STATUS_PATH), exist_ok=True)
        with open(STATUS_PATH, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
    except Exception as e:
        logger.warning(f"Could not write GNN status metadata: {e}")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def fy_start_years(value) -> set:
    """
    Start years covered by a financial-year string. A range such as
    "FY2022/23 - FY2024/25" covers 2022, 2023 and 2024. "Legacy" covers none.
    """
    if value is None:
        return set()
    starts = [int(m.group(1)) for m in FY_RE.finditer(str(value))]
    if not starts:
        return set()
    return set(range(min(starts), max(starts) + 1))


def doc_in_year(doc: Dict, start_year: int) -> bool:
    return any(start_year in fy_start_years(doc.get(key)) for key in FY_KEYS)


def fy_label(start_year: int) -> str:
    return f"{start_year}/{str(start_year + 1)[-2:]}"


def to_float(value) -> float:
    """
    Parse numbers or strings like "Ksh 2.1M" safely. Suffixes are converted to
    millions (k -> 0.001, m -> 1, b -> 1000); bare numbers are returned as-is.
    """
    if value is None or value == "":
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    m = AMOUNT_RE.search(str(value))
    if not m:
        return 0.0
    number = float(m.group(1).replace(",", ""))
    multiplier = {"k": 0.001, "m": 1.0, "b": 1000.0}.get((m.group(2) or "").lower(), 1.0)
    return number * multiplier


# ---------------------------------------------------------------------------
# Model
# ---------------------------------------------------------------------------
class GVAEAnomalyDetector:
    def __init__(
        self,
        input_dim: int = 16,
        hidden_dim: int = 32,
        embedding_dim: int = 16,
        learning_rate: float = 0.01,
        epochs: int = 200,
    ):
        self.input_dim = input_dim
        self.hidden_dim = hidden_dim
        self.embedding_dim = embedding_dim
        self.learning_rate = learning_rate
        self.epochs = epochs

        self.feature_scaler = None
        self.train_losses: List[float] = []
        self.is_trained = False

        # Metadata exposed through the status endpoint
        self.trained_at = None
        self.num_nodes = 0
        self.num_edges = 0
        self.val_auc = None
        self.training_history: List[Dict[str, Any]] = []

        # node_id -> (type, entity, fiscal_year) and the reverse
        self.node_mapping: Dict[int, Tuple[str, str, str]] = {}
        self.reverse_mapping: Dict[Tuple[str, str, str], int] = {}

        self.encoder = None
        self.decoder = None
        self.model = None
        self.optimizer = None

    def _build_model(self, deps: Dict[str, Any]):
        """(Re)create the network with fresh weights and a fresh optimizer."""
        torch = deps["torch"]
        torch_nn = deps["torch_nn"]
        F = deps["F"]
        GCNConv = deps["GCNConv"]
        InnerProductDecoder = deps["InnerProductDecoder"]
        VGAE = deps["VGAE"]

        class VariationalGCNEncoder(torch_nn.Module):
            def __init__(self, in_channels: int, hidden_channels: int, out_channels: int):
                super().__init__()
                self.conv1 = GCNConv(in_channels, hidden_channels)
                self.conv_mu = GCNConv(hidden_channels, out_channels)
                self.conv_logstd = GCNConv(hidden_channels, out_channels)

            def forward(self, x, edge_index):
                x = F.relu(self.conv1(x, edge_index))
                x = F.dropout(x, training=self.training)
                return self.conv_mu(x, edge_index), self.conv_logstd(x, edge_index)

        self.encoder = VariationalGCNEncoder(self.input_dim, self.hidden_dim, self.embedding_dim)
        self.decoder = InnerProductDecoder()
        self.model = VGAE(self.encoder, self.decoder)
        self.optimizer = torch.optim.Adam(self.model.parameters(), lr=self.learning_rate)

    # ------------------------------------------------------------------
    # Feature extraction
    # ------------------------------------------------------------------
    @staticmethod
    def _load_constituencies(db) -> List[Dict[str, str]]:
        try:
            docs = list(db.constituencies.find({}, {"_id": 0, "name": 1, "slug": 1}))
            docs = [d for d in docs if d.get("slug")]
            if docs:
                return [{"name": d.get("name") or d["slug"], "slug": d["slug"]} for d in docs]
        except Exception as e:
            logger.warning(f"Could not load constituencies, using defaults: {e}")
        return DEFAULT_CONSTITUENCIES

    @staticmethod
    def _load_fiscal_years(db) -> List[int]:
        years = set()
        try:
            for key in db.allocations.distinct("fy_key"):
                starts = fy_start_years(key)
                if starts:
                    years.add(min(starts))
        except Exception as e:
            logger.warning(f"Could not load fiscal years, using defaults: {e}")
        return sorted(years) or DEFAULT_START_YEARS

    def extract_features_from_db(self, db, deps: Dict[str, Any], fit_scaler: bool = True):
        """
        Build one feature vector per node.

        fit_scaler=True refits the StandardScaler (training). At detection time
        pass False so the same scaling learned during training is reused.
        """
        np = deps["np"]
        StandardScaler = deps["StandardScaler"]

        if self.feature_scaler is None:
            self.feature_scaler = StandardScaler()

        logger.info("Extracting features from database...")
        self.node_mapping, self.reverse_mapping = {}, {}

        constituencies = self._load_constituencies(db)
        start_years = self._load_fiscal_years(db)
        n_years = len(start_years)

        allocations = list(db.allocations.find({}, {"_id": 0}))
        mp_findings = list(db.audit_findings.find({}, {"_id": 0}))
        gov_profile = db.county_leaders.find_one()
        gov_finances = list(db.county_finances.find({}, {"_id": 0}))
        gov_findings = list(db.county_audit_findings.find({}, {"_id": 0}))
        dept_rows = list(db.department_absorption.find({}, {"_id": 0}))

        node_features: List[List[float]] = []
        node_info: List[Dict[str, Any]] = []

        def register(info: Dict[str, Any]):
            node_id = len(node_info)
            info["node_id"] = node_id
            node_info.append(info)
            key = (info["type"], info["entity"], info["fiscal_year"])
            self.node_mapping[node_id] = key
            self.reverse_mapping[key] = node_id

        def pad(features: List[float]) -> List[float]:
            if len(features) < self.input_dim:
                return features + [0.0] * (self.input_dim - len(features))
            return features[: self.input_dim]

        # ---- Constituency-year nodes ----
        for c in constituencies:
            slug = c["slug"]
            c_findings_all = [f for f in mp_findings if f.get("constituency_slug") == slug]
            all_misap = sum(1 for f in c_findings_all if f.get("finding_type") == "misappropriation")

            for idx, year in enumerate(start_years):
                c_allocs = [a for a in allocations if a.get("constituency_slug") == slug and doc_in_year(a, year)]
                total_allocation = sum(to_float(a.get("amount_kshm")) for a in c_allocs)
                avg_allocation = total_allocation / len(c_allocs) if c_allocs else 0.0

                y_findings = [f for f in c_findings_all if doc_in_year(f, year)]
                num_findings = len(y_findings)
                misap_count = sum(1 for f in y_findings if f.get("finding_type") == "misappropriation")
                total_flagged = sum(to_float(f.get("amount_at_risk")) for f in y_findings)

                is_urban = 1.0 if slug in URBAN_SLUGS else 0.0
                year_frac = idx / max(1, n_years - 1)

                features = [
                    total_allocation / 1000.0,
                    avg_allocation / 100.0,
                    float(len(c_allocs)),
                    num_findings / 10.0,
                    misap_count / 5.0,
                    total_flagged / 100.0,
                    year_frac,
                    float(n_years - idx - 1),
                    1.0 if slug in NORTHERN_SLUGS else 0.0,
                    is_urban,
                    total_allocation / (num_findings + 1),
                    float(np.log1p(total_allocation)),
                    num_findings / (len(c_allocs) + 1),
                    len(c_findings_all) / 10.0,
                    all_misap / 5.0,
                    0.0,
                ]
                node_features.append(pad(features))
                register({
                    "type": "constituency_year",
                    "entity": slug,
                    "constituency": c["name"],
                    "constituency_slug": slug,
                    "fiscal_year": fy_label(year),
                    "fy_start": year,
                    "is_urban": bool(is_urban),
                    "total_allocation_kshm": total_allocation,
                    "num_audit_findings": num_findings,
                    "misappropriation_count": misap_count,
                    "amount_flagged_kshm": total_flagged,
                })

        # ---- Governor-year nodes ----
        if gov_profile:
            gov_name = gov_profile.get("name") or gov_profile.get("governor") or "Governor"
            for idx, year in enumerate(start_years):
                finances = [f for f in gov_finances if doc_in_year(f, year)]
                total_revenue = sum(to_float(f.get("amount_kshb")) for f in finances)
                num_sources = len(finances)

                y_findings = [f for f in gov_findings if doc_in_year(f, year)]
                num_gov_findings = len(y_findings)
                amount_flagged = sum(to_float(f.get("amount_flagged_kshm")) for f in y_findings)

                depts = [d for d in dept_rows if doc_in_year(d, year)]
                rates = [to_float(d.get("absorption_rate")) for d in depts]
                avg_absorption = float(np.mean(rates)) if rates else 0.0
                num_departments = len(depts)

                year_frac = idx / max(1, n_years - 1)

                features = [
                    total_revenue / 10.0,
                    num_sources / 5.0,
                    total_revenue / (num_sources + 1),
                    num_gov_findings / 10.0,
                    amount_flagged / 100.0,
                    amount_flagged / (num_gov_findings + 1),
                    avg_absorption,
                    num_departments / 10.0,
                    avg_absorption * num_departments,
                    year_frac,
                    float(n_years - idx - 1),
                    0.0,
                    0.0,
                    total_revenue / (num_gov_findings + 1),
                    float(np.log1p(total_revenue)),
                    1.0,
                ]
                node_features.append(pad(features))
                register({
                    "type": "governor_year",
                    "entity": "governor",
                    "governor_name": gov_name,
                    "fiscal_year": fy_label(year),
                    "fy_start": year,
                    "is_urban": False,
                    "total_revenue_kshb": total_revenue,
                    "num_audit_findings": num_gov_findings,
                    "amount_flagged_kshm": amount_flagged,
                })

        if not node_features:
            return np.zeros((0, self.input_dim), dtype=np.float32), []

        arr = np.array(node_features, dtype=np.float32)
        if fit_scaler or not hasattr(self.feature_scaler, "mean_"):
            normalized = self.feature_scaler.fit_transform(arr)
        else:
            normalized = self.feature_scaler.transform(arr)
        normalized = np.nan_to_num(normalized).astype(np.float32)

        logger.info(f"Extracted features for {len(node_info)} nodes")
        return normalized, node_info

    # ------------------------------------------------------------------
    # Graph construction
    # ------------------------------------------------------------------
    def construct_graph(self, features, node_info: List[Dict], deps: Dict[str, Any]):
        torch = deps["torch"]
        Data = deps["Data"]

        logger.info("Constructing graph...")
        n_nodes = len(node_info)
        x = torch.tensor(features, dtype=torch.float)

        edges = set()
        for i in range(n_nodes):
            a = node_info[i]
            for j in range(i + 1, n_nodes):
                b = node_info[j]
                connect = False

                if a["type"] == b["type"]:
                    if a["entity"] == b["entity"] and abs(a["fy_start"] - b["fy_start"]) == 1:
                        connect = True
                    elif (
                        a["type"] == "constituency_year"
                        and a["fy_start"] == b["fy_start"]
                        and a["is_urban"] == b["is_urban"]
                    ):
                        connect = True
                elif a["fy_start"] == b["fy_start"]:
                    connect = True

                if connect:
                    edges.add((i, j))
                    edges.add((j, i))

        if edges:
            edge_index = torch.tensor(sorted(edges), dtype=torch.long).t().contiguous()
        else:
            edge_index = torch.tensor([[0, 1], [1, 0]], dtype=torch.long)

        data = Data(x=x, edge_index=edge_index)
        logger.info(f"Constructed graph with {n_nodes} nodes and {edge_index.shape[1]} edges")
        return data

    # ------------------------------------------------------------------
    # Training
    # ------------------------------------------------------------------
    def train(self, db_connection) -> Dict[str, Any]:
        deps = _import_ml_deps()
        torch = deps["torch"]
        np = deps["np"]
        RandomLinkSplit = deps["RandomLinkSplit"]

        logger.info("Starting GNN model training...")

        features, node_info = self.extract_features_from_db(db_connection, deps, fit_scaler=True)
        if len(node_info) < 3:
            return {"status": "error", "message": "Not enough data to build a graph (need at least 3 nodes)."}

        data = self.construct_graph(features, node_info, deps)
        num_nodes = int(data.num_nodes)
        num_edges = int(data.edge_index.size(1))

        torch.manual_seed(42)
        np.random.seed(42)
        self._build_model(deps)

        val_data = None
        if num_edges // 2 >= 20:
            split = RandomLinkSplit(
                num_val=0.1,
                num_test=0.1,
                is_undirected=True,
                add_negative_train_samples=False,
                split_labels=True,
            )
            train_data, val_data, _ = split(data)
            message_edges = train_data.edge_index
            train_pos_edges = train_data.pos_edge_label_index
        else:
            message_edges = data.edge_index
            train_pos_edges = data.edge_index

        x = data.x
        self.model.train()
        self.train_losses = []
        for epoch in range(self.epochs):
            self.optimizer.zero_grad()
            z = self.model.encode(x, message_edges)
            loss = self.model.recon_loss(z, train_pos_edges)
            loss = loss + (1.0 / num_nodes) * self.model.kl_loss()
            loss.backward()
            self.optimizer.step()
            self.train_losses.append(float(loss.item()))

            if epoch % 20 == 0:
                logger.info(f"Epoch: {epoch:03d}, Loss: {loss.item():.4f}")

        val_auc = None
        if val_data is not None:
            try:
                self.model.eval()
                with torch.no_grad():
                    z = self.model.encode(x, message_edges)
                    auc, _ap = self.model.test(z, val_data.pos_edge_label_index, val_data.neg_edge_label_index)
                val_auc = float(auc)
            except Exception as e:
                logger.warning(f"Could not compute validation AUC: {e}")

        self.is_trained = True
        self.trained_at = datetime.now().isoformat(timespec="seconds")
        self.num_nodes = num_nodes
        self.num_edges = num_edges
        self.val_auc = val_auc
        self.training_history.append({
            "date": self.trained_at,
            "nodes": num_nodes,
            "edges": num_edges,
            "val_auc": val_auc,
            "final_loss": self.train_losses[-1],
            "status": "Completed",
        })
        self.training_history = self.training_history[-10:]

        try:
            self.save_model(deps)
        except Exception as e:
            logger.warning(f"Could not save model: {e}")

        _save_gnn_status_metadata({
            "is_trained": True,
            "trained_at": self.trained_at,
            "num_nodes": self.num_nodes,
            "num_edges": self.num_edges,
            "val_auc": self.val_auc,
            "epochs": self.epochs,
            "final_loss": self.train_losses[-1] if self.train_losses else None,
            "model_parameters": {
                "input_dim": self.input_dim,
                "hidden_dim": self.hidden_dim,
                "embedding_dim": self.embedding_dim,
            },
            "history": list(reversed(self.training_history)),
        })

        logger.info("Training completed!")
        return {
            "status": "success",
            "epochs": self.epochs,
            "final_loss": self.train_losses[-1],
            "num_nodes": num_nodes,
            "num_edges": num_edges,
            "val_auc": val_auc,
            "trained_at": self.trained_at,
            "training_losses": self.train_losses[-10:],
        }

    # ------------------------------------------------------------------
    # Detection
    # ------------------------------------------------------------------
    def detect_anomalies(self, db_connection) -> Dict[str, Any]:
        deps = _import_ml_deps()
        torch = deps["torch"]
        np = deps["np"]
        pairwise_distances = deps["pairwise_distances"]
        IsolationForest = deps["IsolationForest"]

        if not self.is_trained:
            loaded = self.load_model(deps)
            if not loaded:
                logger.info("Model not trained, initiating training...")
                train_result = self.train(db_connection)
                if train_result["status"] != "success":
                    return train_result

        logger.info("Detecting anomalies...")

        features, node_info = self.extract_features_from_db(db_connection, deps, fit_scaler=False)
        n = len(node_info)
        if n < 3:
            return {"status": "error", "message": "Not enough data to run detection."}
        data = self.construct_graph(features, node_info, deps)

        self.model.eval()
        with torch.no_grad():
            z = self.model.encode(data.x, data.edge_index)
            adj_pred = self.model.decoder.forward_all(z, sigmoid=True)

        z_np = z.cpu().numpy()
        adj_np = adj_pred.cpu().numpy()

        actual = np.zeros((n, n), dtype=np.float32)
        ei = data.edge_index.cpu().numpy()
        actual[ei[0], ei[1]] = 1.0
        recon_error = np.mean((actual - adj_np) ** 2, axis=1)

        k = min(5, n - 1)
        distances = pairwise_distances(z_np)
        knn_distance = np.mean(np.sort(distances, axis=1)[:, 1 : k + 1], axis=1)

        iso = IsolationForest(contamination=0.1, random_state=42).fit(z_np)
        iso_score = -iso.score_samples(z_np)

        def normalize(arr):
            span = np.max(arr) - np.min(arr)
            return np.zeros_like(arr) if span == 0 else (arr - np.min(arr)) / span

        final_scores = 0.4 * normalize(knn_distance) + 0.3 * normalize(iso_score) + 0.3 * normalize(recon_error)

        n_anomalies = max(1, int(n * 0.1))
        top = np.argsort(final_scores)[-n_anomalies:][::-1]

        anomalies = []
        for rank, idx in enumerate(top, start=1):
            info = node_info[int(idx)]
            anomalies.append({
                "node_id": int(idx),
                "anomaly_score": float(final_scores[idx]),
                "anomaly_rank": rank,
                "node_type": info.get("type", "unknown"),
                "explanation": self._generate_anomaly_explanation(info, float(final_scores[idx])),
                "features": {
                    "financial": {
                        "total_allocation_kshm": info.get("total_allocation_kshm", 0),
                        "total_revenue_kshb": info.get("total_revenue_kshb", 0),
                    },
                    "audit": {
                        "num_findings": info.get("num_audit_findings", 0),
                        "misappropriation_count": info.get("misappropriation_count", 0),
                        "amount_flagged_kshm": info.get("amount_flagged_kshm", 0),
                    },
                },
                "metadata": info,
            })

        logger.info(f"Anomaly detection completed. Found {len(anomalies)} anomalies out of {n} nodes.")
        return {
            "status": "success",
            "timestamp": datetime.now().isoformat(timespec="seconds"),
            "total_nodes_analyzed": n,
            "num_anomalies_detected": len(anomalies),
            "anomaly_rate": len(anomalies) / n,
            "anomalies": anomalies,
            "model_info": {
                "input_dim": self.input_dim,
                "hidden_dim": self.hidden_dim,
                "embedding_dim": self.embedding_dim,
                "epochs_trained": self.epochs,
                "final_training_loss": self.train_losses[-1] if self.train_losses else 0,
            },
            "summary_statistics": {
                "mean_anomaly_score": float(np.mean(final_scores)),
                "std_anomaly_score": float(np.std(final_scores)),
                "max_anomaly_score": float(np.max(final_scores)),
                "min_anomaly_score": float(np.min(final_scores)),
            },
        }

    def _generate_anomaly_explanation(self, info: Dict, anomaly_score: float) -> str:
        reasons = []
        node_type = info.get("type", "unknown")

        if node_type == "constituency_year":
            label = f"{info.get('constituency', 'Unknown')} {info.get('fiscal_year', '')}".strip()
            total_alloc = info.get("total_allocation_kshm", 0)
            findings = info.get("num_audit_findings", 0)
            misap = info.get("misappropriation_count", 0)
            flagged = info.get("amount_flagged_kshm", 0)

            if total_alloc > 500:
                reasons.append(f"Unusually high allocation: KSh {total_alloc:,.1f}M")
            if findings > 5:
                reasons.append(f"High number of audit findings: {findings}")
            if misap > 2:
                reasons.append(f"Multiple misappropriation findings: {misap}")
            if flagged > 50:
                reasons.append(f"Large amount at risk: KSh {flagged:,.1f}M")
            if findings > 0 and total_alloc < 100:
                reasons.append("Disproportionate audit findings relative to allocation size")
            prefix = label

        elif node_type == "governor_year":
            prefix = f"County {info.get('fiscal_year', '')}".strip()
            revenue = info.get("total_revenue_kshb", 0)
            findings = info.get("num_audit_findings", 0)
            flagged = info.get("amount_flagged_kshm", 0)

            if revenue > 10:
                reasons.append(f"Unusually high total revenue: KSh {revenue:,.1f}B")
            if findings > 10:
                reasons.append(f"High number of county audit findings: {findings}")
            if flagged > 100:
                reasons.append(f"Large amount flagged: KSh {flagged:,.1f}M")
        else:
            prefix = "Node"

        if not reasons:
            reasons.append(f"Unusual embedding pattern relative to peers (score {anomaly_score:.3f})")
        return f"{prefix}: " + "; ".join(reasons)

    # ------------------------------------------------------------------
    # Persistence
    # ------------------------------------------------------------------
    def save_model(self, deps: Dict[str, Any], filepath: str = MODEL_PATH) -> bool:
        if not self.is_trained:
            logger.warning("Cannot save model: model not trained yet")
            return False

        torch = deps["torch"]
        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        scaler = self.feature_scaler
        torch.save(
            {
                "model_state_dict": self.model.state_dict(),
                "input_dim": self.input_dim,
                "hidden_dim": self.hidden_dim,
                "embedding_dim": self.embedding_dim,
                "epochs": self.epochs,
                "scaler_mean": scaler.mean_.tolist(),
                "scaler_scale": scaler.scale_.tolist(),
                "scaler_var": scaler.var_.tolist(),
                "node_mapping": {int(k): list(v) for k, v in self.node_mapping.items()},
                "train_losses": self.train_losses,
                "trained_at": self.trained_at,
                "num_nodes": self.num_nodes,
                "num_edges": self.num_edges,
                "val_auc": self.val_auc,
                "training_history": self.training_history,
            },
            filepath,
        )
        logger.info(f"Model saved to {filepath}")
        return True

    def load_model(self, deps: Dict[str, Any] = None, filepath: str = MODEL_PATH) -> bool:
        if not os.path.exists(filepath):
            return False

        if deps is None:
            deps = _import_ml_deps()

        torch = deps["torch"]
        np = deps["np"]
        StandardScaler = deps["StandardScaler"]

        try:
            ckpt = torch.load(filepath, map_location="cpu", weights_only=True)
        except TypeError:
            ckpt = torch.load(filepath, map_location="cpu")

        self.input_dim = ckpt["input_dim"]
        self.hidden_dim = ckpt["hidden_dim"]
        self.embedding_dim = ckpt["embedding_dim"]
        self.epochs = ckpt.get("epochs", self.epochs)
        self._build_model(deps)
        self.model.load_state_dict(ckpt["model_state_dict"])

        scaler = StandardScaler()
        scaler.mean_ = np.array(ckpt["scaler_mean"])
        scaler.scale_ = np.array(ckpt["scaler_scale"])
        scaler.var_ = np.array(ckpt["scaler_var"])
        scaler.n_features_in_ = len(scaler.mean_)
        scaler.n_samples_seen_ = 1
        self.feature_scaler = scaler

        self.node_mapping = {int(k): tuple(v) for k, v in ckpt.get("node_mapping", {}).items()}
        self.reverse_mapping = {v: k for k, v in self.node_mapping.items()}
        self.train_losses = ckpt.get("train_losses", [])
        self.trained_at = ckpt.get("trained_at")
        self.num_nodes = ckpt.get("num_nodes", 0)
        self.num_edges = ckpt.get("num_edges", 0)
        self.val_auc = ckpt.get("val_auc")
        self.training_history = ckpt.get("training_history", [])
        self.is_trained = True

        logger.info(f"Model loaded from {filepath}")
        return True


def get_gnn_detector() -> GVAEAnomalyDetector:
    """Create a fresh detector instance on demand (no global PyTorch state kept in RAM)."""
    return GVAEAnomalyDetector()