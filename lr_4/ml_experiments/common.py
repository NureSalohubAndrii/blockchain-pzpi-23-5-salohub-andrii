import json
from pathlib import Path

import numpy as np
import pandas as pd

from ml.features import AccessFeatureEncoder, make_group_splits
from ml.pipeline import build_model, find_best_threshold

SEED = 42
LR4_DIR = Path(__file__).resolve().parent.parent
LR3_DIR = LR4_DIR.parent / "lr_3"
RESULTS_DIR = LR4_DIR / "results"
MODELS_DIR = LR4_DIR / "models"
DATA_PATH = LR3_DIR / "ml" / "data" / "amazon_employee_access.csv"

# Параметри, вибрані в ЛР 3 на валідаційній вибірці
PARAMS = {
    "LogisticRegression": {"C": 0.1},
    "RandomForest": {"n_estimators": 100, "max_depth": 10, "min_samples_leaf": 5},
    "HistGradientBoosting": {"max_iter": 100, "learning_rate": 0.03, "max_leaf_nodes": 15, "l2_regularization": 1.0},
    "MLP": {"hidden_layer_sizes": (128, 64, 32), "alpha": 0.01, "learning_rate_init": 0.002, "max_iter": 40},
}
BASELINE_FEATURE = "ROLE_DEPTNAME__ROLE_TITLE_te"


def load_splits():
    df = pd.read_csv(DATA_PATH).drop_duplicates().reset_index(drop=True)
    train, val, test = make_group_splits(df, seed=SEED)
    return train, val, test, pd.concat([train, val], ignore_index=True)


def fit_encoder(df: pd.DataFrame):
    encoder = AccessFeatureEncoder(smoothing=10.0, n_splits=5, seed=SEED)
    return encoder, encoder.fit_transform(df, df["target"].values)


def fit_with_threshold(family: str, train, val, full):
    """Поріг підбирається на валідації, остаточна модель навчається на train + val, як у ЛР 3."""
    enc_tr, X_tr = fit_encoder(train)
    probe = build_model(family, PARAMS[family]).fit(X_tr, train["target"].values)
    threshold = find_best_threshold(val["target"].values, probe.predict_proba(enc_tr.transform(val))[:, 1])
    encoder, X = fit_encoder(full)
    return build_model(family, PARAMS[family]).fit(X, full["target"].values), encoder, threshold


def describe(values) -> dict:
    a = np.asarray(values, dtype=float)
    return {
        "n": len(a),
        "mean": round(float(a.mean()), 4),
        "std": round(float(a.std(ddof=1)) if len(a) > 1 else 0.0, 4),
        "min": round(float(a.min()), 4),
        "max": round(float(a.max()), 4),
    }


def save_json(name: str, data: dict) -> None:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / name).write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
