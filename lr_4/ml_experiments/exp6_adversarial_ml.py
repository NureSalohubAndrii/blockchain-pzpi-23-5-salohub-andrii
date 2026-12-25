import json

import joblib
import numpy as np
import onnxruntime as ort
from skl2onnx import convert_sklearn
from skl2onnx.common.data_types import FloatTensorType

from common import LR3_DIR, MODELS_DIR, PARAMS, SEED, fit_encoder, fit_with_threshold, load_splits, save_json
from ml.anomaly import SESSION_FEATURES, generate_telemetry_dataset, train_anomaly_detector
from ml.export_onnx import file_hashes, save_onnx
from ml.pipeline import build_model, compute_metrics

MAIN = "HistGradientBoosting"
# Ресурс і менеджера заявник підмінити не може: перший записано в контракті, другий знає власник
FAKEABLE = ["ROLE_ROLLUP_1", "ROLE_ROLLUP_2", "ROLE_DEPTNAME", "ROLE_TITLE", "ROLE_FAMILY_DESC", "ROLE_FAMILY", "ROLE_CODE"]
CANDIDATES = 30
PAIRS = [
    ("ROLE_TITLE", "ROLE_CODE"),
    ("ROLE_TITLE", "ROLE_FAMILY"),
    ("ROLE_ROLLUP_1", "ROLE_ROLLUP_2"),
    ("ROLE_ROLLUP_2", "ROLE_DEPTNAME"),
    ("ROLE_DEPTNAME", "ROLE_TITLE"),
]


class ConsistencyCheck:
    """Профіль підозрілий, якщо якоїсь пари посадових ознак не було в жодній минулій заявці."""

    def __init__(self, history):
        self.known = {p: set(zip(history[p[0]], history[p[1]])) for p in PAIRS}

    def suspicious(self, df) -> np.ndarray:
        bad = np.zeros(len(df), dtype=bool)
        for a, b in PAIRS:
            bad |= np.array([pair not in self.known[(a, b)] for pair in zip(df[a], df[b])])
        return bad


def greedy_attack(victims, score, history, max_changes: int, allowed=None):
    """Заявник бачить відповідь API і крок за кроком міняє ту ознаку, яка найбільше підвищує оцінку."""
    values = {c: history[c].value_counts().index[:CANDIDATES].tolist() for c in FAKEABLE}
    current = victims.reset_index(drop=True).copy()
    best = score(current)
    changed = [set() for _ in range(len(current))]
    snapshots, queries = [best.copy()], 0
    for _ in range(max_changes):
        top, choice = best.copy(), [None] * len(current)
        for col in FAKEABLE:
            for value in values[col]:
                trial = current.copy()
                trial[col] = value
                s = score(trial)
                queries += 1
                ok = np.array([col not in ch for ch in changed]) & (s > top)
                if allowed is not None:
                    ok &= allowed(trial)
                top[ok] = s[ok]
                for i in np.flatnonzero(ok):
                    choice[i] = (col, value)
        for i, c in enumerate(choice):
            if c:
                current.loc[i, c[0]] = c[1]
                changed[i].add(c[0])
        best = top
        snapshots.append(best.copy())
    return current, snapshots, queries


def attack_access(train, val, test, full) -> dict:
    model, encoder, thr = fit_with_threshold(MAIN, train, val, full)
    y = test["target"].values
    probs = model.predict_proba(encoder.transform(test))[:, 1]
    victims = test[(y == 0) & (probs < thr)]
    score = lambda df: model.predict_proba(encoder.transform(df))[:, 1]
    check = ConsistencyCheck(full)
    passes = lambda df: ~check.suspicious(df)

    adv, steps, queries = greedy_attack(victims, score, full, 3)
    _, aware_steps, _ = greedy_attack(victims, score, full, 3, allowed=passes)

    # Навчання на підроблених заявках: підробки будуються лише з навчальних даних
    rejected = train[train["target"] == 0].sample(300, random_state=SEED)
    enc_tr, X_tr = fit_encoder(train)
    probe = build_model(MAIN, PARAMS[MAIN]).fit(X_tr, train["target"].values)
    fakes, _, _ = greedy_attack(rejected, lambda d: probe.predict_proba(enc_tr.transform(d))[:, 1], train, 2)
    X_full = encoder.transform(full)
    enc_full, X_oof = fit_encoder(full)
    hardened = build_model(MAIN, PARAMS[MAIN]).fit(
        np.vstack([X_oof, enc_full.transform(fakes)]), np.concatenate([full["target"].values, np.zeros(len(fakes), dtype=int)])
    )
    hard_score = lambda df: hardened.predict_proba(enc_full.transform(df))[:, 1]
    hard_victims = victims[hard_score(victims) < thr]
    _, hard_steps, _ = greedy_attack(hard_victims, hard_score, full, 3)

    approved = test[y == 1]
    flagged = check.suspicious(approved)
    already = score(approved) < thr
    return {
        "victims": len(victims),
        "queries_per_step": queries // 3,
        "success_by_changes": [round(float((s >= thr).mean()), 4) for s in steps],
        "consistency_check": {
            "naive_attack_after_check": round(float(((steps[-1] >= thr) & passes(adv)).mean()), 4),
            "aware_attack_by_changes": [round(float((s >= thr).mean()), 4) for s in aware_steps],
            "good_requests_flagged": round(float(flagged.mean()), 4),
            "good_requests_flagged_additionally": round(float((flagged & ~already).mean()), 4),
        },
        "adversarial_training": {
            "victims": len(hard_victims),
            "success_by_changes": [round(float((s >= thr).mean()), 4) for s in hard_steps],
            "clean_before": compute_metrics(y, probs, thr),
            "clean_after": compute_metrics(y, hard_score(test), thr),
        },
    }


def attack_anomaly() -> dict:
    artifact, _ = train_anomaly_detector(seed=SEED)
    model = artifact["model"]
    df = generate_telemetry_dataset(seed=SEED)
    cut = int(len(df) * 0.85)
    past, test = df.iloc[:cut], df.iloc[cut:]
    normal = past[past["is_anomaly"] == 0][SESSION_FEATURES]
    # Межі додаткового правила взято лише зі звичайних минулих сесій
    limits = normal[["requests_per_hour", "unique_resources", "failed_ratio"]].quantile(0.995)
    usual = normal.median()
    attacks = test[test["is_anomaly"] == 1][SESSION_FEATURES].astype(float).reset_index(drop=True)

    def over_limit(x):
        return np.column_stack([x[c].values > limits[c] for c in limits.index]).any(axis=1)

    rows = []
    for caution in np.linspace(0, 1, 11):
        # caution = 0 – атака як є, caution = 1 – сесія не відрізняється від звичайної
        x = attacks + caution * (usual - attacks)
        if caution > 0:
            x["is_new_device"] = attacks["is_new_device"]
        caught = model.predict(x.values) == -1
        rows.append(
            {
                "caution": round(float(caution), 1),
                "missed_model": round(float((~caught).mean()), 4),
                "missed_model_and_limits": round(float((~(caught | over_limit(x))).mean()), 4),
                "requests_per_hour": round(float(x["requests_per_hour"].mean()), 1),
                "unique_resources": round(float(x["unique_resources"].mean()), 1),
            }
        )
    calm = test[test["is_anomaly"] == 0][SESSION_FEATURES].astype(float)
    pred = model.predict(calm.values) == -1
    return {
        "attacks": len(attacks),
        "limits": {k: round(float(v), 3) for k, v in limits.items()},
        "by_caution": rows,
        "false_alarms_model": round(float(pred.mean()), 4),
        "false_alarms_with_limits": round(float((pred | over_limit(calm)).mean()), 4),
    }


def compare_versions(train, val, test, full) -> dict:
    """v1 – логістична регресія, v2 – модель, яка працює в системі. Обидві беруться з файлів ONNX."""
    MODELS_DIR.mkdir(exist_ok=True)
    v1, encoder, thr1 = fit_with_threshold("LogisticRegression", train, val, full)
    n = len(encoder.feature_names)
    onx = convert_sklearn(
        v1, name="logreg_v1", initial_types=[("float_input", FloatTensorType([None, n]))], options={id(v1): {"zipmap": False}}
    )
    v1_path = MODELS_DIR / "logreg_v1.onnx"
    save_onnx(onx, v1_path)
    v2_path = LR3_DIR / "ml" / "artifacts" / "access_model.onnx"
    deployed = joblib.load(LR3_DIR / "ml" / "artifacts" / "access_model.joblib")
    y = test["target"].values
    out, probs = {}, {}
    for name, path, enc, thr in (("v1", v1_path, encoder, thr1), ("v2", v2_path, deployed["encoder"], float(deployed["threshold"]))):
        X = enc.transform(test).astype(np.float32)
        probs[name] = ort.InferenceSession(str(path)).run(None, {"float_input": X})[1][:, 1]
        out[name] = {
            "family": "LogisticRegression" if name == "v1" else MAIN,
            "threshold": thr,
            "keccak256": file_hashes(path)["keccak256"],
            "size_bytes": path.stat().st_size,
            "metrics": compute_metrics(y, probs[name], thr),
        }
    a, b = probs["v1"] >= out["v1"]["threshold"], probs["v2"] >= out["v2"]["threshold"]
    out["test_disagreement"] = {
        "share": round(float((a != b).mean()), 4),
        "v1_right": int(((a != b) & (a == y)).sum()),
        "v2_right": int(((a != b) & (b == y)).sum()),
    }
    # Система подає в ONNX 32-бітні ознаки, а scikit-learn рахує з 64-бітними
    exact = deployed["model"].predict_proba(deployed["encoder"].transform(test))[:, 1]
    out["rounding"] = {
        "max_score_change": round(float(np.abs(exact - probs["v2"]).max()), 4),
        "requests_with_change": int((np.abs(exact - probs["v2"]) > 1e-5).sum()),
        "changed_verdicts": int(((exact >= out["v2"]["threshold"]) != b).sum()),
        "roc_auc_sklearn": compute_metrics(y, exact, out["v2"]["threshold"])["roc_auc"],
    }
    # Однакова випадкова вибірка для запису в ланцюг: по 25 схвалених і відхилених
    rng = np.random.default_rng(SEED)
    rows = np.concatenate([rng.choice(np.flatnonzero(y == c), 25, replace=False) for c in (1, 0)])
    out["samples"] = [
        {"row": int(i), "label": int(y[i]), "v1": round(float(probs["v1"][i]), 4), "v2": round(float(probs["v2"][i]), 4)} for i in rows
    ]
    return out


def main() -> None:
    splits = load_splits()
    result = {
        "experiment": "exp6_ml",
        "access_attack": attack_access(*splits),
        "anomaly_attack": attack_anomaly(),
        "versions": compare_versions(*splits),
    }
    save_json("exp6_ml_part.json", result)
    print(json.dumps({k: v for k, v in result.items() if k != "versions"}, indent=1))
    print({k: v for k, v in result["versions"].items() if k != "samples"})


if __name__ == "__main__":
    main()
