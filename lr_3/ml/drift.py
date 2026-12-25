import numpy as np
from scipy.stats import ks_2samp


def compute_psi(reference: np.ndarray, current: np.ndarray, bins: int = 10) -> float:
    ref = np.asarray(reference, dtype=float)
    cur = np.asarray(current, dtype=float)
    if len(ref) == 0 or len(cur) == 0:
        return 0.0

    quantiles = np.linspace(0, 1, bins + 1)
    edges = np.unique(np.quantile(ref, quantiles))
    if len(edges) < 3:
        edges = np.linspace(float(ref.min()) - 1e-6, float(ref.max()) + 1e-6, bins + 1)
    else:
        edges[0] = -np.inf
        edges[-1] = np.inf

    ref_counts, _ = np.histogram(ref, bins=edges)
    cur_counts, _ = np.histogram(cur, bins=edges)

    eps = 1e-4
    ref_pct = np.clip(ref_counts / max(len(ref), 1), eps, 1.0)
    cur_pct = np.clip(cur_counts / max(len(cur), 1), eps, 1.0)

    psi = float(np.sum((cur_pct - ref_pct) * np.log(cur_pct / ref_pct)))
    return round(max(psi, 0.0), 4)


def classify_drift_status(psi_value: float) -> str:
    if psi_value >= 0.25:
        return "CRITICAL"
    if psi_value >= 0.10:
        return "WARNING"
    return "OK"


def evaluate_drift(
    reference_scores: np.ndarray,
    current_scores: np.ndarray,
    reference_matrix: np.ndarray,
    current_matrix: np.ndarray,
    feature_names: list,
) -> dict:
    score_psi = compute_psi(reference_scores, current_scores)
    ks_stat, ks_p = ks_2samp(reference_scores, current_scores)

    feature_drifts = []
    for idx, name in enumerate(feature_names):
        f_psi = compute_psi(reference_matrix[:, idx], current_matrix[:, idx])
        feature_drifts.append(
            {
                "feature": name,
                "psi": f_psi,
                "status": classify_drift_status(f_psi),
            }
        )

    feature_drifts.sort(key=lambda x: x["psi"], reverse=True)
    max_psi = max([score_psi] + [f["psi"] for f in feature_drifts])
    overall_status = classify_drift_status(max_psi)

    if overall_status == "CRITICAL":
        alert = "Виявлено критичний дрейф даних (PSI >= 0.25): рекомендовано перенавчання моделі."
    elif overall_status == "WARNING":
        alert = "Помірний зсув розподілу даних (0.10 <= PSI < 0.25): посилений моніторинг."
    else:
        alert = "Розподіл вхідних даних стабільний (PSI < 0.10)."

    return {
        "score_psi": score_psi,
        "max_psi": max_psi,
        "ks_statistic": round(float(ks_stat), 4),
        "ks_pvalue": round(float(ks_p), 6),
        "status": overall_status,
        "alert": alert,
        "top_drifted_features": feature_drifts[:8],
        "all_features": feature_drifts,
    }
