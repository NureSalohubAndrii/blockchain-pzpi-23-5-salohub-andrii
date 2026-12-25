import numpy as np
from sklearn.metrics import f1_score, precision_score, recall_score, roc_auc_score

from common import BASELINE_FEATURE, PARAMS, SEED, describe, fit_encoder, fit_with_threshold, load_splits, save_json
from ml.anomaly import SESSION_FEATURES, generate_telemetry_dataset, train_anomaly_detector
from ml.features import BASE_FEATURES
from ml.pipeline import build_model, compute_metrics, find_best_threshold

MAIN = "HistGradientBoosting"
METRICS = ("roc_auc", "pr_auc_risk", "f1_macro", "recall_risk", "precision_risk")
LEVELS = [0.0, 0.10, 0.25, 0.40, 0.60]
REPEATS = 10


def manager_bootstrap(groups: np.ndarray, n_boot: int, seed: int):
    """Вибирає менеджерів, а не окремі заявки: заявки одного менеджера схожі між собою."""
    rng = np.random.default_rng(seed)
    rows = [np.flatnonzero(groups == g) for g in np.unique(groups)]
    for _ in range(n_boot):
        yield np.concatenate([rows[i] for i in rng.integers(0, len(rows), len(rows))])


def holm(p_values: list) -> list:
    """Поправка Холма на кількість порівнянь."""
    order = np.argsort(p_values)
    adjusted, running = np.zeros(len(p_values)), 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (len(p_values) - rank) * p_values[i]))
        adjusted[i] = running
    return adjusted.tolist()


def compare_models(y, groups, scored: dict, n_boot: int = 2000) -> dict:
    samples = {name: {m: [] for m in METRICS} for name in scored}
    for idx in manager_bootstrap(groups, n_boot, SEED):
        for name, (probs, thr) in scored.items():
            m = compute_metrics(y[idx], probs[idx], thr)
            for key in METRICS:
                samples[name][key].append(m[key])

    table = []
    for name, (probs, thr) in scored.items():
        m = compute_metrics(y, probs, thr)
        table.append(
            {
                "model": name,
                "threshold": thr,
                **{k: m[k] for k in METRICS},
                "ci95": {k: [round(float(v), 4) for v in np.percentile(samples[name][k], [2.5, 97.5])] for k in METRICS},
            }
        )

    tests = []
    for name in scored:
        if name == MAIN:
            continue
        for key in ("roc_auc", "pr_auc_risk", "f1_macro"):
            diff = np.array(samples[MAIN][key]) - np.array(samples[name][key])
            tail = min((diff <= 0).sum(), (diff >= 0).sum())
            tests.append(
                {
                    "against": name,
                    "metric": key,
                    "difference": round(float(table_value(table, MAIN, key) - table_value(table, name, key)), 4),
                    "ci95": [round(float(v), 4) for v in np.percentile(diff, [2.5, 97.5])],
                    "p_value": round(float(min(1.0, 2 * (tail + 1) / (n_boot + 1))), 4),
                }
            )
    # Порівнянь дванадцять, тому p-значення скориговано методом Холма
    adjusted = holm([t["p_value"] for t in tests])
    for t, p in zip(tests, adjusted):
        t["p_holm"] = round(float(p), 4)
        t["significant"] = bool(p < 0.05)
    return {"n_boot": n_boot, "models": table, "tests": tests}


def table_value(table, name, key):
    return next(row[key] for row in table if row["model"] == name)


def unknown_values(df, level, rng):
    """Частину значень замінено номерами, яких не було в навчанні."""
    out = df.copy()
    for col in BASE_FEATURES:
        mask = rng.random(len(out)) < level
        out.loc[mask, col] = rng.integers(900000, 999999, mask.sum())
    return out


def swapped_values(df, level, rng):
    """Частину значень узято з інших заявок, тобто номери справжні, але чужі."""
    out = df.copy()
    for col in BASE_FEATURES:
        mask = rng.random(len(out)) < level
        out.loc[mask, col] = rng.choice(df[col].values, mask.sum())
    return out


def access_robustness(encoder, models: dict, test, y) -> dict:
    result = {}
    for kind, distort in (("unknown", unknown_values), ("swapped", swapped_values)):
        result[kind] = {}
        for name, (model, thr) in models.items():
            rows = []
            for level in LEVELS:
                runs = []
                for rep in range(REPEATS):
                    rng = np.random.default_rng(SEED + 1000 * rep + int(level * 100))
                    probs = model.predict_proba(encoder.transform(distort(test, level, rng)))[:, 1]
                    m = compute_metrics(y, probs, thr)
                    m["flagged"] = float((probs < thr).mean())
                    runs.append(m)
                rows.append(
                    {
                        "level": level,
                        **{k: describe([r[k] for r in runs]) for k in ("roc_auc", "pr_auc_risk", "recall_risk", "precision_risk", "flagged")},
                    }
                )
            result[kind][name] = rows
    return result


def anomaly_robustness() -> list:
    artifact, _ = train_anomaly_detector(seed=SEED)
    model = artifact["model"]
    df = generate_telemetry_dataset(seed=SEED)
    test = df.iloc[int(len(df) * 0.85) :].reset_index(drop=True)
    y = test["is_anomaly"].values
    rows = []
    for level in LEVELS:
        runs = []
        for rep in range(REPEATS):
            rng = np.random.default_rng(SEED + 1000 * rep + int(level * 100))
            x = test[SESSION_FEATURES].astype(float).copy()
            n = len(x)
            x["hour"] = (x["hour"] + rng.normal(0, 6 * level, n)) % 24
            x["requests_per_hour"] = (x["requests_per_hour"] * (1 + rng.normal(0, level, n))).clip(0, 300)
            x["unique_resources"] = (x["unique_resources"] * (1 + rng.normal(0, level, n))).clip(0, 100)
            x["failed_ratio"] = (x["failed_ratio"] + rng.normal(0, 0.35 * level, n)).clip(0, 1)
            flip = rng.random(n) < level / 2
            x.loc[flip, "is_new_device"] = 1 - x.loc[flip, "is_new_device"]
            pred = (model.predict(x.values) == -1).astype(int)
            runs.append(
                {
                    "roc_auc": roc_auc_score(y, -model.score_samples(x.values)),
                    "f1": f1_score(y, pred, zero_division=0),
                    "recall": recall_score(y, pred, zero_division=0),
                    "precision": precision_score(y, pred, zero_division=0),
                    "false_alarms": float(pred[y == 0].mean()),
                }
            )
        rows.append({"level": level, **{k: describe([r[k] for r in runs]) for k in runs[0]}})
    return rows


def learning_curve(full, test, y, threshold: float) -> list:
    managers = full["MGR_ID"].unique()
    rows = []
    for share in (0.10, 0.25, 0.50, 0.75, 0.90):
        runs, sizes = [], []
        for rep in range(REPEATS):
            rng = np.random.default_rng(SEED + 1000 * rep + int(share * 100))
            chosen = rng.choice(managers, int(round(len(managers) * share)), replace=False)
            part = full[full["MGR_ID"].isin(chosen)].reset_index(drop=True)
            encoder, X = fit_encoder(part)
            model = build_model(MAIN, PARAMS[MAIN]).fit(X, part["target"].values)
            runs.append(compute_metrics(y, model.predict_proba(encoder.transform(test))[:, 1], threshold))
            sizes.append(len(part))
        rows.append({"share": share, "size": int(np.mean(sizes)), **{k: describe([r[k] for r in runs]) for k in ("roc_auc", "pr_auc_risk")}})
    return rows


def main() -> None:
    train, val, test, full = load_splits()
    y, groups = test["target"].values, test["MGR_ID"].values

    enc_tr, _ = fit_encoder(train)
    encoder, _ = fit_encoder(full)
    col = encoder.feature_names.index(BASELINE_FEATURE)
    rule_thr = find_best_threshold(val["target"].values, enc_tr.transform(val)[:, col])
    X_test = encoder.transform(test)
    scored = {"Просте правило": (X_test[:, col], rule_thr)}
    fitted = {}
    for family in PARAMS:
        model, enc, thr = fit_with_threshold(family, train, val, full)
        scored[family] = (model.predict_proba(enc.transform(test))[:, 1], thr)
        fitted[family] = (model, thr)

    curve = learning_curve(full, test, y, fitted[MAIN][1])
    full_metrics = compute_metrics(y, *scored[MAIN])
    curve.append({"share": 1.0, "size": len(full), **{k: describe([full_metrics[k]]) for k in ("roc_auc", "pr_auc_risk")}})

    result = {
        "experiment": "exp3_ml_robustness",
        "test": {"rows": len(test), "managers": int(len(np.unique(groups))), "rejected": int((y == 0).sum())},
        "comparison": compare_models(y, groups, scored),
        "access_robustness": access_robustness(encoder, {k: fitted[k] for k in (MAIN, "LogisticRegression")}, test, y),
        "anomaly_robustness": anomaly_robustness(),
        "learning_curve": curve,
    }
    save_json("exp3_ml_robustness.json", result)
    for row in result["comparison"]["models"]:
        print(row["model"], row["roc_auc"], row["ci95"]["roc_auc"], row["pr_auc_risk"], row["f1_macro"])
    for t in result["comparison"]["tests"]:
        print(t)


if __name__ == "__main__":
    main()
