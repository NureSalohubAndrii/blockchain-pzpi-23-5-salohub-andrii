import hashlib
import json
import time
from pathlib import Path

import joblib
import matplotlib
import numpy as np
import pandas as pd
from eth_utils import keccak
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    average_precision_score,
    confusion_matrix,
    f1_score,
    precision_recall_curve,
    precision_score,
    recall_score,
    roc_auc_score,
    roc_curve,
)
from sklearn.model_selection import StratifiedGroupKFold, train_test_split
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from ml.anomaly import train_anomaly_detector
from ml.drift import evaluate_drift
from ml.features import AccessFeatureEncoder, make_group_splits

matplotlib.use("Agg")
import matplotlib.pyplot as plt

SEED = 42
BASE_DIR = Path(__file__).resolve().parent
DATA_PATH = BASE_DIR / "data" / "amazon_employee_access.csv"
ARTIFACTS_DIR = BASE_DIR / "artifacts"
PLOTS_DIR = BASE_DIR / "plots"


def compute_metrics(y_true: np.ndarray, probs: np.ndarray, threshold: float = 0.5) -> dict:
    preds = (probs >= threshold).astype(int)
    y_risk = (y_true == 0).astype(int)
    p_risk = 1.0 - probs
    pred_risk = (preds == 0).astype(int)
    return {
        "roc_auc": round(float(roc_auc_score(y_true, probs)), 4),
        "pr_auc_risk": round(float(average_precision_score(y_risk, p_risk)), 4),
        "f1_macro": round(float(f1_score(y_true, preds, average="macro", zero_division=0)), 4),
        "f1_risk": round(float(f1_score(y_risk, pred_risk, zero_division=0)), 4),
        "precision_risk": round(float(precision_score(y_risk, pred_risk, zero_division=0)), 4),
        "recall_risk": round(float(recall_score(y_risk, pred_risk, zero_division=0)), 4),
        "precision_approve": round(float(precision_score(y_true, preds, zero_division=0)), 4),
        "recall_approve": round(float(recall_score(y_true, preds, zero_division=0)), 4),
    }


def bootstrap_ci(y_true: np.ndarray, probs: np.ndarray, threshold: float, n_boot: int = 400) -> dict:
    rng = np.random.default_rng(SEED)
    n = len(y_true)
    roc_vals = []
    pr_vals = []
    f1_vals = []
    for _ in range(n_boot):
        idx = rng.integers(0, n, size=n)
        yt = y_true[idx]
        if len(np.unique(yt)) < 2:
            continue
        pr = probs[idx]
        m = compute_metrics(yt, pr, threshold)
        roc_vals.append(m["roc_auc"])
        pr_vals.append(m["pr_auc_risk"])
        f1_vals.append(m["f1_macro"])
    return {
        "roc_auc_ci95": [round(float(np.percentile(roc_vals, 2.5)), 4), round(float(np.percentile(roc_vals, 97.5)), 4)],
        "pr_auc_risk_ci95": [round(float(np.percentile(pr_vals, 2.5)), 4), round(float(np.percentile(pr_vals, 97.5)), 4)],
        "f1_macro_ci95": [round(float(np.percentile(f1_vals, 2.5)), 4), round(float(np.percentile(f1_vals, 97.5)), 4)],
    }


def find_best_threshold(y_true: np.ndarray, probs: np.ndarray) -> float:
    best_t = 0.5
    best_f1 = -1.0
    for t in np.linspace(0.05, 0.95, 91):
        score = float(f1_score(y_true, (probs >= t).astype(int), average="macro", zero_division=0))
        if score > best_f1:
            best_f1 = score
            best_t = float(t)
    return round(best_t, 3)


def build_model(family: str, params: dict):
    if family == "LogisticRegression":
        return Pipeline(
            [
                ("scaler", StandardScaler()),
                (
                    "clf",
                    LogisticRegression(
                        C=params.get("C", 1.0),
                        class_weight="balanced",
                        max_iter=500,
                        random_state=SEED,
                    ),
                ),
            ]
        )
    if family == "RandomForest":
        return RandomForestClassifier(
            n_estimators=params.get("n_estimators", 150),
            max_depth=params.get("max_depth", 12),
            min_samples_leaf=params.get("min_samples_leaf", 5),
            class_weight="balanced_subsample",
            n_jobs=-1,
            random_state=SEED,
        )
    if family == "HistGradientBoosting":
        return HistGradientBoostingClassifier(
            max_iter=params.get("max_iter", 200),
            learning_rate=params.get("learning_rate", 0.05),
            max_leaf_nodes=params.get("max_leaf_nodes", 31),
            l2_regularization=params.get("l2_regularization", 1.0),
            class_weight="balanced",
            random_state=SEED,
        )
    if family == "MLP":
        return Pipeline(
            [
                ("scaler", StandardScaler()),
                (
                    "clf",
                    MLPClassifier(
                        hidden_layer_sizes=params.get("hidden_layer_sizes", (128, 64, 32)),
                        alpha=params.get("alpha", 0.001),
                        learning_rate_init=params.get("learning_rate_init", 0.001),
                        max_iter=params.get("max_iter", 40),
                        early_stopping=True,
                        validation_fraction=0.15,
                        n_iter_no_change=8,
                        random_state=SEED,
                    ),
                ),
            ]
        )
    raise ValueError(f"Unknown model family: {family}")


def measure_latency_ms(model, sample_row: np.ndarray, repeats: int = 80) -> float:
    x_one = sample_row.reshape(1, -1)
    model.predict_proba(x_one)
    t0 = time.perf_counter()
    for _ in range(repeats):
        model.predict_proba(x_one)
    elapsed = (time.perf_counter() - t0) * 1000.0 / repeats
    return round(elapsed, 4)


def file_hashes(path: Path) -> dict:
    data = path.read_bytes()
    return {
        "file": path.name,
        "size_bytes": len(data),
        "sha256": "0x" + hashlib.sha256(data).hexdigest(),
        "keccak256": "0x" + keccak(data).hex(),
    }


LABELS = {
    "LogisticRegression": "Логістична регресія",
    "RandomForest": "Random Forest",
    "HistGradientBoosting": "HistGB",
    "MLP": "MLP",
}


def dec(value: float, digits: int = 3) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def pct(value: float) -> str:
    return f"{value * 100:.1f} %".replace(".", ",")


def num(value: int) -> str:
    return f"{int(value):,}".replace(",", " ")


def save(fig, name: str) -> None:
    fig.tight_layout()
    fig.savefig(PLOTS_DIR / name, dpi=200)
    plt.close(fig)


def make_plots(
    train_df: pd.DataFrame,
    val_df: pd.DataFrame,
    X_train: np.ndarray,
    y_train: np.ndarray,
    X_val: np.ndarray,
    y_val: np.ndarray,
    rule_scores: np.ndarray,
    calibration: list,
    train_val_df: pd.DataFrame,
    test_df: pd.DataFrame,
    X_test: np.ndarray,
    y_test: np.ndarray,
    encoder: AccessFeatureEncoder,
    best_models: dict,
    test_probs: dict,
    test_thresholds: dict,
    cv_summary: dict,
    best_family: str,
    mlp_loss_curve: list,
    drift_info: dict,
    ref_scores: np.ndarray,
    drifted_scores: np.ndarray,
) -> dict:
    PLOTS_DIR.mkdir(parents=True, exist_ok=True)
    # Криві навчання: частка менеджерів, енкодер щоразу навчається лише на цій частці
    rng = np.random.default_rng(SEED)
    managers = rng.permutation(train_df["MGR_ID"].unique())
    sizes, tr_scores, va_scores = [], [], []
    for frac in (0.1, 0.2, 0.4, 0.6, 0.8, 1.0):
        part = train_df[train_df["MGR_ID"].isin(managers[: int(len(managers) * frac)])].reset_index(drop=True)
        enc = AccessFeatureEncoder(smoothing=10.0, n_splits=5, seed=SEED)
        X_part, y_part = enc.fit_transform(part, part["target"].values), part["target"].values
        model = build_model(best_family, best_models[best_family]["params"]).fit(X_part, y_part)
        sizes.append(len(part))
        tr_scores.append(roc_auc_score(y_part, model.predict_proba(X_part)[:, 1]))
        va_scores.append(roc_auc_score(val_df["target"], model.predict_proba(enc.transform(val_df))[:, 1]))
    plot_data = {"learning_curve": {"sizes": sizes, "train": [round(v, 4) for v in tr_scores], "val": [round(v, 4) for v in va_scores]}}
    fig, axes = plt.subplots(1, 2, figsize=(9.5, 3.8))
    axes[0].plot(sizes, tr_scores, marker="o", label="навчальна вибірка")
    axes[0].plot(sizes, va_scores, marker="s", label="валідаційна вибірка")
    axes[0].set_xticks([5000, 10000, 15000, 20000], ["5 000", "10 000", "15 000", "20 000"])
    axes[0].set_xlabel("Кількість заявок для навчання")
    axes[0].set_ylabel("ROC-AUC")
    axes[0].legend()
    axes[1].plot(range(1, len(mlp_loss_curve) + 1), mlp_loss_curve, marker="o", markersize=3)
    axes[1].set_xlabel("Епоха")
    axes[1].set_ylabel("Функція втрат MLP")
    save(fig, "01_learning_curves.png")

    best_p = test_probs[best_family]
    best_t = test_thresholds[best_family]
    best_pred = (best_p >= best_t).astype(int)
    cm = confusion_matrix(y_test, best_pred, labels=[0, 1])
    share = cm / cm.sum(axis=1, keepdims=True)
    fig, ax = plt.subplots(figsize=(5, 4))
    ax.imshow(share, cmap="Blues", vmin=0, vmax=1)
    ax.set_xticks([0, 1], ["відхилити", "схвалити"])
    ax.set_yticks([0, 1], ["відхилено", "схвалено"])
    ax.set_xlabel("Порада моделі")
    ax.set_ylabel("Справжнє рішення")
    for i in range(2):
        for j in range(2):
            ax.text(j, i, f"{num(cm[i, j])}\n{pct(share[i, j])}", ha="center", va="center", color="white" if share[i, j] > 0.5 else "black")
    save(fig, "02_confusion_matrix.png")
    plot_data["confusion_matrix"] = cm.tolist()

    y_risk = (y_test == 0).astype(int)
    curves = {"Просте правило": rule_scores, **{LABELS[f]: p for f, p in test_probs.items()}}
    styles = dict(zip(curves, [":", "-.", "--", "-", (0, (3, 1, 1, 1))]))
    fig, axes = plt.subplots(1, 2, figsize=(9.8, 4.2))
    for name, probs in curves.items():
        fpr, tpr, _ = roc_curve(y_test, probs)
        axes[0].plot(fpr, tpr, linestyle=styles[name], label=f"{name}, {dec(roc_auc_score(y_test, probs))}")
        prec, rec, _ = precision_recall_curve(y_risk, 1.0 - probs)
        axes[1].plot(rec, prec, linestyle=styles[name], label=f"{name}, {dec(average_precision_score(y_risk, 1.0 - probs))}")
    axes[0].plot([0, 1], [0, 1], color="gray", linewidth=0.8)
    axes[0].set_xlabel("Частка помилково схвалених")
    axes[0].set_ylabel("Частка правильно схвалених")
    axes[0].legend(fontsize=8, title="ROC-AUC", title_fontsize=8)
    axes[1].axhline(y_risk.mean(), color="gray", linewidth=0.8)
    axes[1].set_xlabel("Повнота для відхилених (Recall)")
    axes[1].set_ylabel("Точність для відхилених (Precision)")
    axes[1].set_ylim(0, 1)
    axes[1].legend(fontsize=8, title="PR-AUC", title_fontsize=8)
    save(fig, "03_roc_pr_curves.png")

    perm = permutation_importance(
        best_models[best_family]["model"], X_test, y_test, n_repeats=6, scoring="roc_auc", random_state=SEED, n_jobs=-1
    )
    order = np.argsort(perm.importances_mean)[::-1][:12][::-1]
    fig, ax = plt.subplots(figsize=(8, 4.4))
    ax.barh([encoder.feature_names[i] for i in order], perm.importances_mean[order], xerr=perm.importances_std[order], capsize=3)
    ax.set_xlabel("Зменшення ROC-AUC після перемішування ознаки")
    save(fig, "04_feature_importance.png")
    plot_data["importance"] = {encoder.feature_names[i]: [round(float(perm.importances_mean[i]), 4), round(float(perm.importances_std[i]), 4)] for i in np.argsort(perm.importances_mean)[::-1]}

    families = list(cv_summary)
    x = np.arange(len(families))
    fig, ax = plt.subplots(figsize=(8, 4))
    for shift, (key, label) in enumerate([("roc_auc", "ROC-AUC"), ("f1_macro", "F1-macro"), ("pr_auc_risk", "PR-AUC для відхилених")]):
        ax.bar(x + (shift - 1) * 0.26, [cv_summary[f][f"{key}_mean"] for f in families], 0.26, yerr=[cv_summary[f][f"{key}_std"] for f in families], capsize=3, label=label)
    ax.set_xticks(x, [LABELS[f] for f in families])
    ax.set_ylim(0, 0.9)
    ax.set_ylabel("Середнє на п’яти фолдах")
    ax.legend(loc="upper right", ncols=3, fontsize=8.5)
    save(fig, "05_model_comparison.png")

    # Вплив складності дерев і кількості ітерацій, інші параметри як у найкращої конфігурації
    base_params = best_models[best_family]["params"]
    fig, axes = plt.subplots(1, 2, figsize=(9.5, 3.8))
    plot_data["hyperparameters"] = {}
    for ax, key, values, label in (
        (axes[0], "max_leaf_nodes", [4, 8, 15, 31, 63], "Найбільша кількість листків"),
        (axes[1], "max_iter", [25, 50, 100, 200, 400], "Кількість дерев"),
    ):
        tr_line, va_line = [], []
        for value in values:
            m = build_model(best_family, {**base_params, key: value}).fit(X_train, y_train)
            tr_line.append(roc_auc_score(y_train, m.predict_proba(X_train)[:, 1]))
            va_line.append(roc_auc_score(y_val, m.predict_proba(X_val)[:, 1]))
        ax.plot(values, tr_line, marker="o", label="навчальна вибірка")
        ax.plot(values, va_line, marker="s", label="валідаційна вибірка")
        ax.set_xscale("log", base=2)
        ax.set_xticks(values, [str(v) for v in values])
        ax.set_xlabel(label)
        ax.set_ylabel("ROC-AUC")
        ax.legend()
        plot_data["hyperparameters"][key] = {"values": values, "train": [round(v, 4) for v in tr_line], "val": [round(v, 4) for v in va_line]}
    save(fig, "06_hyperparameter_effect.png")

    fig, axes = plt.subplots(1, 2, figsize=(9.8, 3.9))
    bins = np.linspace(0.1, 0.95, 35)
    axes[0].hist(best_p[y_test == 1], bins=bins, density=True, histtype="step", linewidth=1.5, label="справді схвалені")
    axes[0].hist(best_p[y_test == 0], bins=bins, density=True, histtype="step", linewidth=1.5, linestyle="--", label="справді відхилені")
    axes[0].axvline(best_t, color="black", linewidth=1, label=f"поріг {dec(best_t, 2)}")
    axes[0].set_xlabel("Оцінка моделі")
    axes[0].set_ylabel("Щільність")
    axes[0].set_ylim(0, 5.6)
    axes[0].legend(fontsize=8.5, loc="upper left")
    axes[1].plot([c["mean_score"] for c in calibration], [c["approved_share"] for c in calibration], marker="o", label="на тестовій вибірці")
    axes[1].plot([0, 1], [0, 1], color="gray", linewidth=0.8, label="якби оцінка була ймовірністю")
    axes[1].set_xlabel("Середня оцінка моделі в групі")
    axes[1].set_ylabel("Частка справді схвалених")
    axes[1].set_xlim(0, 1)
    axes[1].set_ylim(0, 1.03)
    axes[1].legend(fontsize=8.5, loc="lower right")
    save(fig, "07_error_analysis_scores.png")

    counts = test_df["RESOURCE"].map(train_val_df["RESOURCE"].value_counts()).fillna(0).values
    groups = [("0", counts == 0), ("1–5", (counts >= 1) & (counts <= 5)), ("6–30", (counts >= 6) & (counts <= 30)), ("понад 30", counts > 30)]
    rows = []
    for name, mask in groups:
        rej, app = mask & (y_test == 0), mask & (y_test == 1)
        rows.append({"group": name, "count": int(mask.sum()), "rejected": int(rej.sum()), "missed": round(float((best_pred[rej] == 1).mean()), 4), "false_alarm": round(float((best_pred[app] == 0).mean()), 4), "roc_auc": round(float(roc_auc_score(y_test[mask], best_p[mask])), 4)})
    plot_data["error_groups"] = rows
    fig, ax = plt.subplots(figsize=(8, 4))
    x = np.arange(len(rows))
    b1 = ax.bar(x - 0.19, [r["missed"] * 100 for r in rows], 0.38, label="пропущено відмов")
    b2 = ax.bar(x + 0.19, [r["false_alarm"] * 100 for r in rows], 0.38, label="хибних порад відхилити", color="lightgray", edgecolor="black", linewidth=0.8)
    for b in (b1, b2):
        ax.bar_label(b, labels=[f"{v:.1f}".replace(".", ",") for v in b.datavalues], padding=2, fontsize=8.5)
    ax.set_xticks(x, [f"{r['group']}\n(заявок {num(r['count'])})" for r in rows])
    ax.set_xlabel("Скільки разів ресурс трапився в навчальних даних")
    ax.set_ylabel("Частка помилок, %")
    ax.set_ylim(0, 100)
    ax.legend()
    save(fig, "08_error_analysis_groups.png")

    top = drift_info["top_drifted_features"][:8][::-1]
    names = [d["feature"] for d in top]
    fig, axes = plt.subplots(1, 2, figsize=(10.5, 4), gridspec_kw={"width_ratios": [1, 1.1]})
    axes[0].hist(ref_scores, bins=bins, density=True, histtype="step", linewidth=1.5, label="еталон")
    axes[0].hist(drifted_scores, bins=bins, density=True, histtype="step", linewidth=1.5, linestyle="--", label="штучний дрейф")
    axes[0].set_xlabel("Оцінка моделі")
    axes[0].set_ylabel("Щільність")
    axes[0].legend(loc="upper left")
    y = np.arange(len(names))
    axes[1].barh(y + 0.19, [d["psi"] for d in top], 0.38, label="штучний дрейф")
    axes[1].barh(y - 0.19, [max(drift_info["control"]["feature_psi"][n], 0.001) for n in names], 0.38, label="без дрейфу", color="lightgray", edgecolor="black", linewidth=0.8)
    axes[1].axvline(0.25, color="black", linewidth=1, linestyle="--", label="поріг 0,25")
    axes[1].set_xscale("log")
    axes[1].set_xlim(0.0009, 100)
    axes[1].set_yticks(y, names, fontsize=8)
    axes[1].set_xlabel("PSI (логарифмічна шкала)")
    axes[1].legend(fontsize=8.5, loc="lower right")
    save(fig, "09_data_drift.png")
    return plot_data


BASELINE_FEATURE = "ROLE_DEPTNAME__ROLE_TITLE_te"


def evaluate_baseline_rule(val_encoder, X_val, y_val, final_encoder, X_test, y_test) -> dict:
    """Просте правило: частка схвалених заявок для пари «відділ і посада»."""
    val_scores = X_val[:, val_encoder.feature_names.index(BASELINE_FEATURE)]
    test_scores = X_test[:, final_encoder.feature_names.index(BASELINE_FEATURE)]
    threshold = find_best_threshold(y_val, val_scores)
    return {
        "threshold": threshold,
        "test_metrics": compute_metrics(y_test, test_scores, threshold),
        "test_ci95": bootstrap_ci(y_test, test_scores, threshold),
    }


def compare_with_random_split(df: pd.DataFrame, test_size: int, family: str, params: dict) -> dict:
    """Та сама модель за звичайного випадкового поділу, щоб показати вплив витоку через менеджера."""
    tr, te = train_test_split(df, test_size=test_size, stratify=df["target"], random_state=SEED)
    tr, te = tr.reset_index(drop=True), te.reset_index(drop=True)
    enc = AccessFeatureEncoder(smoothing=10.0, n_splits=5, seed=SEED)
    model = build_model(family, params).fit(enc.fit_transform(tr, tr["target"].values), tr["target"].values)
    probs = model.predict_proba(enc.transform(te))[:, 1]
    y = te["target"].values
    return {
        "random_split_roc_auc": round(float(roc_auc_score(y, probs)), 4),
        "random_split_pr_auc_risk": round(float(average_precision_score(1 - y, 1 - probs)), 4),
        "managers_seen_in_train": round(float(te["MGR_ID"].isin(tr["MGR_ID"]).mean()), 4),
    }


def score_calibration(probs: np.ndarray, y_true: np.ndarray) -> list:
    """Частка справді схвалених заявок у групах за оцінкою моделі."""
    edges = np.quantile(probs, [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0])
    groups = np.clip(np.searchsorted(edges, probs, side="right") - 1, 0, len(edges) - 2)
    return [
        {
            "score_from": round(float(edges[g]), 3),
            "score_to": round(float(edges[g + 1]), 3),
            "mean_score": round(float(probs[groups == g].mean()), 3),
            "approved_share": round(float(y_true[groups == g].mean()), 3),
            "count": int((groups == g).sum()),
        }
        for g in range(len(edges) - 1)
    ]


def run_drift_experiment(model, encoder, test_df, test_probs, X_test):
    """Еталон – половина тестових заявок. Друга половина перевіряється без змін і зі штучним дрейфом."""
    rng = np.random.default_rng(SEED)
    order = rng.permutation(len(test_df))
    ref_idx, cur_idx = order[: len(order) // 2], order[len(order) // 2 :]

    control = evaluate_drift(test_probs[ref_idx], test_probs[cur_idx], X_test[ref_idx], X_test[cur_idx], encoder.feature_names)

    drifted_df = test_df.iloc[cur_idx].reset_index(drop=True)
    drifted_df["RESOURCE"] = rng.integers(900000, 999999, size=len(drifted_df))
    drifted_df["ROLE_TITLE"] = rng.choice(test_df["ROLE_TITLE"].unique()[:10], size=len(drifted_df))
    X_drifted = encoder.transform(drifted_df)
    drifted_scores = model.predict_proba(X_drifted)[:, 1]
    info = evaluate_drift(test_probs[ref_idx], drifted_scores, X_test[ref_idx], X_drifted, encoder.feature_names)

    y_cur = test_df["target"].values[cur_idx]
    info["control"] = {k: control[k] for k in ("score_psi", "max_psi", "ks_statistic", "ks_pvalue", "status")}
    info["control"]["feature_psi"] = {f["feature"]: f["psi"] for f in control["all_features"]}
    info["roc_auc_before"] = round(float(roc_auc_score(y_cur, test_probs[cur_idx])), 4)
    info["roc_auc_after"] = round(float(roc_auc_score(y_cur, drifted_scores)), 4)
    del info["all_features"]
    return info, X_test[ref_idx], test_probs[ref_idx], drifted_scores


def run_pipeline():
    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    PLOTS_DIR.mkdir(parents=True, exist_ok=True)

    raw_df = pd.read_csv(DATA_PATH)
    clean_df = raw_df.drop_duplicates().reset_index(drop=True)
    train_df, val_df, test_df = make_group_splits(clean_df, seed=SEED)

    y_train = train_df["target"].values
    y_val = val_df["target"].values
    y_test = test_df["target"].values

    val_encoder = AccessFeatureEncoder(smoothing=10.0, n_splits=5, seed=SEED)
    X_train = val_encoder.fit_transform(train_df, y_train)
    X_val = val_encoder.transform(val_df)

    search_space = {
        "LogisticRegression": [{"C": 0.1}, {"C": 1.0}, {"C": 5.0}],
        "RandomForest": [
            {"n_estimators": 100, "max_depth": 10, "min_samples_leaf": 5},
            {"n_estimators": 150, "max_depth": 14, "min_samples_leaf": 4},
            {"n_estimators": 200, "max_depth": 18, "min_samples_leaf": 2},
        ],
        "HistGradientBoosting": [
            {"max_iter": 100, "learning_rate": 0.03, "max_leaf_nodes": 15, "l2_regularization": 1.0},
            {"max_iter": 200, "learning_rate": 0.03, "max_leaf_nodes": 31, "l2_regularization": 1.0},
            {"max_iter": 100, "learning_rate": 0.06, "max_leaf_nodes": 15, "l2_regularization": 0.5},
            {"max_iter": 200, "learning_rate": 0.06, "max_leaf_nodes": 31, "l2_regularization": 1.0},
            {"max_iter": 300, "learning_rate": 0.06, "max_leaf_nodes": 63, "l2_regularization": 2.0},
            {"max_iter": 200, "learning_rate": 0.10, "max_leaf_nodes": 31, "l2_regularization": 1.0},
            {"max_iter": 300, "learning_rate": 0.10, "max_leaf_nodes": 63, "l2_regularization": 2.0},
        ],
        "MLP": [
            {"hidden_layer_sizes": (64, 32), "alpha": 0.001, "learning_rate_init": 0.001, "max_iter": 35},
            {"hidden_layer_sizes": (128, 64, 32), "alpha": 0.001, "learning_rate_init": 0.001, "max_iter": 40},
            {"hidden_layer_sizes": (128, 64, 32), "alpha": 0.01, "learning_rate_init": 0.002, "max_iter": 40},
        ],
    }

    tuning_rows = []
    best_params = {}
    val_thresholds = {}
    for family, grid in search_space.items():
        best_auc = -1.0
        best_cfg = None
        best_thr = 0.5
        for cfg in grid:
            t0 = time.perf_counter()
            model = build_model(family, cfg)
            model.fit(X_train, y_train)
            elapsed = round(time.perf_counter() - t0, 3)
            probs = model.predict_proba(X_val)[:, 1]
            thr = find_best_threshold(y_val, probs)
            m = compute_metrics(y_val, probs, thr)
            row = {
                "family": family,
                "params": json.dumps(cfg),
                "val_roc_auc": m["roc_auc"],
                "val_pr_auc_risk": m["pr_auc_risk"],
                "val_f1_macro": m["f1_macro"],
                "val_threshold": thr,
                "train_time_sec": elapsed,
            }
            for k, v in cfg.items():
                row[k] = str(v) if isinstance(v, tuple) else v
            tuning_rows.append(row)
            if m["roc_auc"] > best_auc:
                best_auc = m["roc_auc"]
                best_cfg = cfg
                best_thr = thr
        best_params[family] = best_cfg
        val_thresholds[family] = best_thr

    train_val_df = pd.concat([train_df, val_df], ignore_index=True)
    y_tv = train_val_df["target"].values

    cv_summary = {}
    cv = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=SEED)
    for family, cfg in best_params.items():
        fold_metrics = []
        for tr_i, va_i in cv.split(train_val_df, y_tv, train_val_df["MGR_ID"].values):
            f_enc = AccessFeatureEncoder(smoothing=10.0, n_splits=4, seed=SEED)
            X_f_tr = f_enc.fit_transform(train_val_df.iloc[tr_i], y_tv[tr_i])
            X_f_va = f_enc.transform(train_val_df.iloc[va_i])
            mdl = build_model(family, cfg)
            mdl.fit(X_f_tr, y_tv[tr_i])
            p_va = mdl.predict_proba(X_f_va)[:, 1]
            fold_metrics.append(compute_metrics(y_tv[va_i], p_va, val_thresholds[family]))
        cv_summary[family] = {
            "roc_auc_mean": round(float(np.mean([f["roc_auc"] for f in fold_metrics])), 4),
            "roc_auc_std": round(float(np.std([f["roc_auc"] for f in fold_metrics])), 4),
            "pr_auc_risk_mean": round(float(np.mean([f["pr_auc_risk"] for f in fold_metrics])), 4),
            "pr_auc_risk_std": round(float(np.std([f["pr_auc_risk"] for f in fold_metrics])), 4),
            "f1_macro_mean": round(float(np.mean([f["f1_macro"] for f in fold_metrics])), 4),
            "f1_macro_std": round(float(np.std([f["f1_macro"] for f in fold_metrics])), 4),
        }

    final_encoder = AccessFeatureEncoder(smoothing=10.0, n_splits=5, seed=SEED)
    X_tv = final_encoder.fit_transform(train_val_df, y_tv)
    X_test = final_encoder.transform(test_df)

    best_models = {}
    test_probs = {}
    comparison_table = []
    mlp_loss_curve = []

    for family, cfg in best_params.items():
        t0 = time.perf_counter()
        mdl = build_model(family, cfg)
        mdl.fit(X_tv, y_tv)
        train_sec = round(time.perf_counter() - t0, 3)

        if family == "MLP":
            mlp_loss_curve = [round(float(v), 5) for v in mdl.named_steps["clf"].loss_curve_]

        probs = mdl.predict_proba(X_test)[:, 1]
        test_probs[family] = probs
        m_test = compute_metrics(y_test, probs, val_thresholds[family])
        ci = bootstrap_ci(y_test, probs, val_thresholds[family])
        latency = measure_latency_ms(mdl, X_test[0])

        tmp_path = ARTIFACTS_DIR / f"_tmp_{family}.joblib"
        joblib.dump(mdl, tmp_path, compress=3)
        size_kb = round(tmp_path.stat().st_size / 1024.0, 2)
        tmp_path.unlink()

        best_models[family] = {"model": mdl, "params": cfg, "metrics": m_test}
        comparison_table.append(
            {
                "family": family,
                "best_params": cfg,
                "threshold": val_thresholds[family],
                "test_metrics": m_test,
                "test_ci95": ci,
                "cv_5fold": cv_summary[family],
                "train_time_sec": train_sec,
                "predict_latency_ms": latency,
                "model_size_kb": size_kb,
            }
        )

    # Модель обирається за перехресною перевіркою на train+val, тестова вибірка тут не використовується
    best_entry = max(comparison_table, key=lambda item: item["cv_5fold"]["roc_auc_mean"])
    best_family = best_entry["family"]
    winning_model = best_models[best_family]["model"]
    winning_threshold = val_thresholds[best_family]

    drift_info, ref_matrix, ref_scores, drifted_scores = run_drift_experiment(
        winning_model, final_encoder, test_df, test_probs[best_family], X_test
    )
    baseline_rule = evaluate_baseline_rule(val_encoder, X_val, y_val, final_encoder, X_test, y_test)
    split_check = compare_with_random_split(clean_df, len(test_df), best_family, best_params[best_family])
    calibration = score_calibration(test_probs[best_family], y_test)

    access_artifact = {
        "model_family": best_family,
        "model": winning_model,
        "encoder": final_encoder,
        "threshold": winning_threshold,
        "reference_scores": ref_scores.tolist(),
        "reference_matrix_sample": ref_matrix.tolist(),
        "feature_names": final_encoder.feature_names,
        "metrics": best_entry["test_metrics"],
        "seed": SEED,
    }
    access_model_path = ARTIFACTS_DIR / "access_model.joblib"
    joblib.dump(access_artifact, access_model_path, compress=3)

    anomaly_artifact, anomaly_metrics = train_anomaly_detector(seed=SEED)
    anomaly_model_path = ARTIFACTS_DIR / "anomaly_model.joblib"
    joblib.dump(anomaly_artifact, anomaly_model_path, compress=3)

    hashes = {
        "access_model": file_hashes(access_model_path),
        "anomaly_model": file_hashes(anomaly_model_path),
    }

    plot_data = make_plots(
        train_df=train_df,
        val_df=val_df,
        X_train=X_train,
        y_train=y_train,
        X_val=X_val,
        y_val=y_val,
        rule_scores=X_test[:, final_encoder.feature_names.index(BASELINE_FEATURE)],
        calibration=calibration,
        train_val_df=train_val_df,
        test_df=test_df,
        X_test=X_test,
        y_test=y_test,
        encoder=final_encoder,
        best_models=best_models,
        test_probs=test_probs,
        test_thresholds=val_thresholds,
        cv_summary=cv_summary,
        best_family=best_family,
        mlp_loss_curve=mlp_loss_curve,
        drift_info=drift_info,
        ref_scores=ref_scores,
        drifted_scores=drifted_scores,
    )

    summary = {
        "seed": SEED,
        "dataset": {
            "raw_rows": int(len(raw_df)),
            "clean_rows": int(len(clean_df)),
            "train_rows": int(len(train_df)),
            "val_rows": int(len(val_df)),
            "test_rows": int(len(test_df)),
            "approve_rate": round(float(clean_df["target"].mean()), 4),
            "split_strategy": "StratifiedGroupKFold by MGR_ID (0 manager overlap)",
        },
        "best_access_model": best_family,
        "models": comparison_table,
        "anomaly_detector": anomaly_metrics,
        "baseline_rule": baseline_rule,
        "split_check": split_check,
        "score_calibration": calibration,
        "drift_simulation": drift_info,
        "plot_data": plot_data,
        "model_hashes": hashes,
    }

    (ARTIFACTS_DIR / "metrics_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    (ARTIFACTS_DIR / "model_hashes.json").write_text(json.dumps(hashes, indent=2), encoding="utf-8")
    (ARTIFACTS_DIR / "tuning_results.json").write_text(json.dumps(tuning_rows, indent=2), encoding="utf-8")
    pd.DataFrame(tuning_rows).to_csv(ARTIFACTS_DIR / "tuning_results.csv", index=False)

    from ml.export_onnx import export_all

    onnx_res = export_all()
    hashes = onnx_res["hashes"]

    print(f"Best access model: {best_family}")
    for row in comparison_table:
        m = row["test_metrics"]
        print(
            f"  {row['family']:22s} | ROC-AUC={m['roc_auc']:.4f} | PR-AUC(0)={m['pr_auc_risk']:.4f} "
            f"| F1-macro={m['f1_macro']:.4f} | Latency={row['predict_latency_ms']:.3f}ms | Size={row['model_size_kb']}KB"
        )
    print(f"  Просте правило         | ROC-AUC={baseline_rule['test_metrics']['roc_auc']:.4f}")
    print(f"Anomaly IsolationForest | ROC-AUC={anomaly_metrics['test_roc_auc']} | F1={anomaly_metrics['test_f1']}")
    print(f"Access model keccak256:  {hashes['access_model']['keccak256']}")
    print(f"Anomaly model keccak256: {hashes['anomaly_model']['keccak256']}")
    print(f"Generated plots: {sorted([p.name for p in PLOTS_DIR.glob('*.png')])}")


if __name__ == "__main__":
    run_pipeline()
