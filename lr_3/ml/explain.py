import numpy as np
import pandas as pd

FEATURE_LABELS = {
    "RESOURCE": "Ресурс (історія схвалень)",
    "MGR_ID": "Менеджер / команда",
    "ROLE_ROLLUP_1": "Ієрархія ролі (рівень 1)",
    "ROLE_ROLLUP_2": "Ієрархія ролі (рівень 2)",
    "ROLE_DEPTNAME": "Департамент",
    "ROLE_TITLE": "Посада працівника",
    "ROLE_FAMILY_DESC": "Опис сімейства ролі",
    "ROLE_FAMILY": "Сімейство ролі",
    "ROLE_CODE": "Код ролі",
    "RESOURCE__ROLE_TITLE": "Зв'язка Ресурс + Посада",
    "ROLE_DEPTNAME__ROLE_TITLE": "Зв'язка Департамент + Посада",
    "MGR_ID__RESOURCE": "Зв'язка Менеджер + Ресурс",
}


def explain_prediction(artifact: dict, raw_record: dict, top_k: int = 6) -> dict:
    encoder = artifact["encoder"]
    model = artifact["model"]
    threshold = float(artifact.get("threshold", 0.5))

    df = pd.DataFrame([raw_record])
    x_vec = encoder.transform(df)[0]
    base_vec = encoder.train_means.copy()

    prob = float(model.predict_proba(x_vec.reshape(1, -1))[0, 1])
    base_prob = float(model.predict_proba(base_vec.reshape(1, -1))[0, 1])

    grouped_indices = {}
    for idx, fname in enumerate(encoder.feature_names):
        base_name = fname[:-3] if fname.endswith("_te") else fname[:-5]
        grouped_indices.setdefault(base_name, []).append(idx)

    factors = []
    for group_name, indices in grouped_indices.items():
        without_group = x_vec.copy()
        without_group[indices] = base_vec[indices]
        prob_without = float(model.predict_proba(without_group.reshape(1, -1))[0, 1])

        only_group = base_vec.copy()
        only_group[indices] = x_vec[indices]
        prob_only = float(model.predict_proba(only_group.reshape(1, -1))[0, 1])

        impact = 0.5 * ((prob - prob_without) + (prob_only - base_prob))
        raw_val = raw_record.get(group_name)
        if raw_val is None and "__" in group_name:
            a, b = group_name.split("__")
            raw_val = f"{raw_record.get(a)} / {raw_record.get(b)}"

        factors.append(
            {
                "feature": group_name,
                "label": FEATURE_LABELS.get(group_name, group_name),
                "value": str(raw_val),
                "impact": round(impact, 4),
                "direction": "APPROVE" if impact >= 0 else "REJECT",
            }
        )

    factors.sort(key=lambda item: abs(item["impact"]), reverse=True)

    verdict = "APPROVE" if prob >= threshold else "REJECT"
    confidence = prob if verdict == "APPROVE" else (1.0 - prob)
    confidence_bps = int(round(max(0.0, min(1.0, confidence)) * 10000))

    return {
        "verdict": verdict,
        "approve_probability": round(prob, 4),
        "reject_probability": round(1.0 - prob, 4),
        "base_probability": round(base_prob, 4),
        "confidence": round(confidence, 4),
        "confidence_bps": confidence_bps,
        "threshold": threshold,
        "top_factors": factors[:top_k],
    }
