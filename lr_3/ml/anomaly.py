import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, f1_score, precision_score, recall_score, roc_auc_score

SESSION_FEATURES = [
    "hour",
    "requests_per_hour",
    "unique_resources",
    "failed_ratio",
    "is_new_device",
]


def generate_telemetry_dataset(n_total: int = 6000, seed: int = 42) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    start_ts = 1735689600
    timestamps = start_ts + np.arange(n_total) * 300

    is_anom = rng.random(n_total) < 0.035
    hours = np.zeros(n_total)
    reqs = np.zeros(n_total)
    uniq = np.zeros(n_total)
    fail_ratio = np.zeros(n_total)
    new_dev = np.zeros(n_total)

    norm_mask = ~is_anom
    n_norm = int(norm_mask.sum())
    late_flag = rng.random(n_norm) < 0.06
    norm_hours = np.where(
        late_flag,
        rng.uniform(21.0, 23.8, n_norm),
        rng.normal(13.5, 2.7, n_norm).clip(7.0, 21.0),
    )
    hours[norm_mask] = norm_hours
    reqs[norm_mask] = rng.poisson(18, n_norm).clip(1, 60)
    uniq[norm_mask] = rng.poisson(4, n_norm).clip(1, 14)
    fail_ratio[norm_mask] = rng.beta(1.2, 25.0, n_norm).clip(0.0, 0.35)
    new_dev[norm_mask] = (rng.random(n_norm) < 0.05).astype(float)

    n_anom = int(is_anom.sum())
    hours[is_anom] = rng.choice([0, 1, 2, 3, 4, 5, 23], n_anom) + rng.uniform(0, 0.9, n_anom)
    reqs[is_anom] = rng.normal(82, 26, n_anom).clip(25, 220)
    uniq[is_anom] = rng.normal(20, 7, n_anom).clip(5, 55)
    fail_ratio[is_anom] = rng.beta(5.0, 4.0, n_anom).clip(0.1, 0.95)
    new_dev[is_anom] = (rng.random(n_anom) < 0.72).astype(float)

    return pd.DataFrame(
        {
            "timestamp": timestamps,
            "hour": np.round(hours, 2),
            "requests_per_hour": reqs.astype(int),
            "unique_resources": uniq.astype(int),
            "failed_ratio": np.round(fail_ratio, 4),
            "is_new_device": new_dev.astype(int),
            "is_anomaly": is_anom.astype(int),
        }
    )


def train_anomaly_detector(seed: int = 42) -> tuple[dict, dict]:
    df = generate_telemetry_dataset(seed=seed)
    n = len(df)
    tr_end = int(n * 0.70)
    va_end = int(n * 0.85)

    train_df = df.iloc[:tr_end]
    val_df = df.iloc[tr_end:va_end]
    test_df = df.iloc[va_end:]

    assert train_df["timestamp"].max() < val_df["timestamp"].min()
    assert val_df["timestamp"].max() < test_df["timestamp"].min()

    X_tr = train_df[SESSION_FEATURES].values
    X_va = val_df[SESSION_FEATURES].values
    y_va = val_df["is_anomaly"].values
    X_te = test_df[SESSION_FEATURES].values
    y_te = test_df["is_anomaly"].values

    rule_preds = ((test_df["hour"] < 6) | (test_df["requests_per_hour"] > 50)).astype(int).values
    rule_metrics = {
        "f1": round(float(f1_score(y_te, rule_preds)), 4),
        "precision": round(float(precision_score(y_te, rule_preds, zero_division=0)), 4),
        "recall": round(float(recall_score(y_te, rule_preds, zero_division=0)), 4),
    }

    best_f1 = -1.0
    best_cfg = None
    best_model = None
    for n_est in [100, 200]:
        for contam in [0.025, 0.035, 0.045]:
            iso = IsolationForest(n_estimators=n_est, contamination=contam, random_state=seed)
            iso.fit(X_tr)
            preds_va = (iso.predict(X_va) == -1).astype(int)
            score_f1 = float(f1_score(y_va, preds_va, zero_division=0))
            if score_f1 > best_f1:
                best_f1 = score_f1
                best_cfg = {"n_estimators": n_est, "contamination": contam}
                best_model = iso

    full_train = pd.concat([train_df, val_df], ignore_index=True)
    final_model = IsolationForest(
        n_estimators=best_cfg["n_estimators"],
        contamination=best_cfg["contamination"],
        random_state=seed,
    )
    final_model.fit(full_train[SESSION_FEATURES].values)

    raw_scores_te = -final_model.score_samples(X_te)
    preds_te = (final_model.predict(X_te) == -1).astype(int)

    raw_train = -final_model.score_samples(full_train[SESSION_FEATURES].values)
    score_min = float(np.percentile(raw_train, 1))
    score_max = float(np.percentile(raw_train, 99.5))

    metrics = {
        "split_strategy": "chronological_70_15_15",
        "baseline_rule": rule_metrics,
        "best_params": best_cfg,
        "test_roc_auc": round(float(roc_auc_score(y_te, raw_scores_te)), 4),
        "test_pr_auc": round(float(average_precision_score(y_te, raw_scores_te)), 4),
        "test_f1": round(float(f1_score(y_te, preds_te, zero_division=0)), 4),
        "test_precision": round(float(precision_score(y_te, preds_te, zero_division=0)), 4),
        "test_recall": round(float(recall_score(y_te, preds_te, zero_division=0)), 4),
    }

    artifact = {
        "model": final_model,
        "features": SESSION_FEATURES,
        "score_min": score_min,
        "score_max": score_max,
        "feature_means": full_train[SESSION_FEATURES].mean().to_dict(),
        "metrics": metrics,
    }
    return artifact, metrics


def predict_session_anomaly(artifact: dict, session: dict) -> dict:
    model = artifact["model"]
    features = artifact["features"]
    vec = np.array([[float(session[f]) for f in features]])
    raw_score = float(-model.score_samples(vec)[0])
    is_anomaly = bool(model.predict(vec)[0] == -1)

    lo = artifact["score_min"]
    hi = artifact["score_max"]
    norm = (raw_score - lo) / max(hi - lo, 1e-6)
    norm = float(np.clip(norm, 0.0, 1.0))
    anomaly_bps = int(round(norm * 10000))

    reason_code = 1
    if session["failed_ratio"] >= 0.4:
        reason_code = 3
    elif session["unique_resources"] >= 15:
        reason_code = 2
    elif session["hour"] < 6 or session["hour"] >= 23:
        reason_code = 1

    factors = []
    means = artifact["feature_means"]
    for f in features:
        val = float(session[f])
        mean_val = float(means[f])
        factors.append(
            {
                "feature": f,
                "value": val,
                "baseline_mean": round(mean_val, 2),
                "deviation": round(val - mean_val, 2),
            }
        )

    return {
        "is_anomaly": is_anomaly,
        "anomaly_score": round(norm, 4),
        "anomaly_score_bps": anomaly_bps,
        "reason_code": reason_code,
        "factors": factors,
    }
