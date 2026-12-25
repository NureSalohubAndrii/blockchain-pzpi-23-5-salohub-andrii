import json

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from common import LR4_DIR, RESULTS_DIR

PLOTS_DIR = LR4_DIR / "plots"
MODEL_NAMES = {
    "Просте правило": "Просте\nправило",
    "LogisticRegression": "Логістична\nрегресія",
    "RandomForest": "Random\nForest",
    "HistGradientBoosting": "HistGB",
    "MLP": "MLP",
}


def load(name: str) -> dict:
    return json.loads((RESULTS_DIR / name).read_text(encoding="utf-8"))


def save(fig, name: str) -> None:
    PLOTS_DIR.mkdir(exist_ok=True)
    fig.tight_layout()
    fig.savefig(PLOTS_DIR / name, dpi=200)
    plt.close(fig)


def dec(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def num(value: float) -> str:
    return f"{value:,.0f}".replace(",", " ")


def pct(values) -> list:
    return [100 * v for v in values]


def plot_latency(exp1, sepolia):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4), gridspec_kw={"width_ratios": [1.3, 1]})
    names = list(exp1["latency_raw_ms"])
    a.boxplot([exp1["latency_raw_ms"][n][5:] for n in names], tick_labels=names, showfliers=False)
    a.tick_params(axis="x", rotation=25)
    a.set_ylabel("Час підтвердження, мс")
    a.set_xlabel("Локальна мережа Hardhat")
    rows = [t for t in sepolia["transactions"] if "confirmed_within_sec" in t]
    b.bar(range(1, len(rows) + 1), [t["confirmed_within_sec"] for t in rows])
    b.axhline(30, color="black", linestyle="--", linewidth=1, label="вимога NFR-01, 30 с")
    b.set_ylim(0, 36)
    b.set_ylabel("Потрапила в блок не пізніше, с")
    b.set_xticks(range(1, len(rows) + 1))
    b.set_xlabel("Номер транзакції в Sepolia")
    b.legend()
    save(fig, "01_latency.png")


def plot_gas(exp1):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
    x = [r["record_index"] for r in exp1["record_scaling"]]
    for key, label, style in (("submit_gas", "submitRequest", "-"), ("attach_gas", "attachRecommendation", "--"), ("approve_gas", "approveRequest", "-.")):
        a.plot(x, [r[key] / 1000 for r in exp1["record_scaling"]], style, label=label)
    a.set_ylim(0, 150)
    a.set_xlabel("Скільки заявок уже є в контракті")
    a.set_ylabel("Газ, тис.")
    a.legend()
    sizes = sorted({m["batch_size"] for m in exp1["merkle_scaling"]})
    pick = lambda key, s: np.median([m[key] for m in exp1["merkle_scaling"] if m["batch_size"] == s]) / 1000
    b.plot(sizes, [pick("anchor_gas", s) for s in sizes], "-o", label="anchorAuditBatch")
    b.plot(sizes, [pick("verify_leaf_gas", s) for s in sizes], "--s", label="verifyAuditLeaf")
    b.set_xscale("log", base=2)
    b.set_xticks(sizes, [num(s) for s in sizes])
    b.set_ylim(0, 100)
    b.set_xlabel("Записів у пакеті (логарифмічна шкала)")
    b.set_ylabel("Газ, тис.")
    b.legend()
    save(fig, "02_gas_scaling.png")


def plot_api_load(exp2):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
    users = [r["users"] for r in exp2["predict_load"]]
    a.errorbar(users, [r["rps"]["mean"] for r in exp2["predict_load"]], [r["rps"]["std"] for r in exp2["predict_load"]], marker="o", capsize=4)
    a.set_ylim(0)
    a.set_xlabel("Одночасних користувачів")
    a.set_ylabel("Запитів за секунду")
    for key, label, style in (("median", "половина запитів", "-o"), ("p95", "95 % запитів", "--s"), ("p99", "99 % запитів", ":^")):
        b.plot(users, [r["latency_ms"][key] for r in exp2["predict_load"]], style, label=label)
    b.set_ylim(0)
    b.set_xlabel("Одночасних користувачів")
    b.set_ylabel("Час відповіді, не більше ніж, мс")
    b.legend()
    save(fig, "03_api_load.png")


def plot_bottleneck(exp2):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
    q = exp2["oracle_queue"]
    users = [r["users"] for r in q]
    a.errorbar(users, [r["drain_ms"]["mean"] / 1000 for r in q], [r["drain_ms"]["std"] / 1000 for r in q], marker="o", capsize=4, label="остання заявка")
    a.plot(users, [r["wait_ms"]["median"] / 1000 for r in q], "--s", label="половина заявок")
    a.set_ylim(0)
    a.set_xlabel("Заявок подано одночасно")
    a.set_ylabel("Час до рекомендації, с")
    a.legend()
    r = exp2["audit_read"]
    b.errorbar([x["requests"] for x in r], [x["latency_ms"]["mean"] for x in r], [x["latency_ms"]["std"] for x in r], marker="o", capsize=4)
    b.set_ylim(0)
    b.set_xlabel("Скільки заявок є в контракті")
    b.set_ylabel("Відповідь /api/audit, мс")
    save(fig, "04_oracle_and_audit.png")


def plot_e2e(exp2):
    parts = [
        ("submit_tx", "Транзакція submitRequest"),
        ("poll_wait", "Очікування опитування оракула"),
        ("ml", "Прогноз і пояснення моделі"),
        ("oracle_other", "Читання стану і запис доказу"),
        ("recommend_tx", "Транзакція attachRecommendation"),
        ("approve_tx", "Транзакція approveRequest"),
        ("check_access", "Перевірка checkAccess"),
    ]
    fig, ax = plt.subplots(figsize=(9, 3.8))
    means = [exp2["e2e_ms"][k]["mean"] for k, _ in parts]
    y = np.arange(len(parts))[::-1]
    ax.barh(y, means, xerr=[[0] * len(parts), [exp2["e2e_ms"][k]["std"] for k, _ in parts]], capsize=3)
    for yi, (k, _), m in zip(y, parts, means):
        ax.text((m + exp2["e2e_ms"][k]["std"]) * 1.15, yi, dec(m), va="center")
    ax.set_yticks(y, [label for _, label in parts])
    ax.set_xscale("log")
    ax.set_xlim(0.1, 6000)
    ax.set_xlabel("Середній час, мс (логарифмічна шкала)")
    save(fig, "05_e2e_breakdown.png")


def plot_models(exp3):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
    models = exp3["comparison"]["models"]
    for i, m in enumerate(models):
        lo, hi = m["ci95"]["roc_auc"]
        a.errorbar(i, m["roc_auc"], [[m["roc_auc"] - lo], [hi - m["roc_auc"]]], fmt="o", color="tab:blue", capsize=5)
    a.set_xticks(range(len(models)), [MODEL_NAMES[m["model"]] for m in models])
    a.set_ylabel("ROC-AUC і 95 % інтервал")
    tests = [t for t in exp3["comparison"]["tests"] if t["metric"] == "roc_auc"]
    for i, t in enumerate(tests):
        lo, hi = t["ci95"]
        b.errorbar(t["difference"], i, xerr=[[t["difference"] - lo], [hi - t["difference"]]], fmt="o", color="tab:blue", capsize=5)
        b.text(hi + 0.006, i, "p = " + dec(t["p_holm"], 3) if t["p_holm"] < 0.9995 else "p = 1", va="center")
    b.axvline(0, color="black", linewidth=1)
    b.set_xlim(-0.05, 0.215)
    b.set_ylim(-0.5, len(tests) - 0.5)
    b.set_yticks(range(len(tests)), [MODEL_NAMES[t["against"]].replace("\n", " ") for t in tests])
    b.set_xlabel("На скільки ROC-AUC у HistGB більший")
    save(fig, "06_model_significance.png")


def plot_access_noise(exp3):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
    for kind, style, label in (("unknown", "-o", "невідомі значення"), ("swapped", "--s", "значення з інших заявок")):
        rows = exp3["access_robustness"][kind]["HistGradientBoosting"]
        x = [100 * r["level"] for r in rows]
        a.errorbar(x, [r["roc_auc"]["mean"] for r in rows], [r["roc_auc"]["std"] for r in rows], fmt=style, capsize=4, label=label)
        b.errorbar(x, pct(r["recall_risk"]["mean"] for r in rows), pct(r["recall_risk"]["std"] for r in rows), fmt=style, capsize=4, label=label)
    rule = exp3["comparison"]["models"][0]["roc_auc"]
    a.axhline(rule, color="black", linestyle=":", linewidth=1, label="просте правило без спотворень")
    a.set_ylabel("ROC-AUC")
    b.set_ylabel("Знайдено відмов, %")
    b.set_ylim(0, 45)
    for ax in (a, b):
        ax.set_xlabel("Частка спотворених значень, %")
        ax.legend()
    save(fig, "07_access_noise.png")


def plot_anomaly_noise(exp3):
    fig, ax = plt.subplots(figsize=(7, 4))
    rows = exp3["anomaly_robustness"]
    x = [100 * r["level"] for r in rows]
    for key, style, label in (("recall", "-o", "знайдено аномалій"), ("precision", "--s", "правильних тривог серед усіх"), ("false_alarms", ":^", "обмежено звичайних сесій")):
        ax.errorbar(x, pct(r[key]["mean"] for r in rows), pct(r[key]["std"] for r in rows), fmt=style, capsize=4, label=label)
    ax.set_xlabel("Рівень шуму, %")
    ax.set_ylabel("Частка, %")
    ax.set_ylim(0, 105)
    ax.legend()
    save(fig, "08_anomaly_noise.png")


def plot_learning_curve(exp3):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4))
    rows = exp3["learning_curve"]
    x = [r["size"] for r in rows]
    for ax, key, label in ((a, "roc_auc", "ROC-AUC"), (b, "pr_auc_risk", "PR-AUC для відхилених")):
        ax.errorbar(x, [r[key]["mean"] for r in rows], [r[key]["std"] for r in rows], marker="o", capsize=4)
        ax.set_xlabel("Заявок для навчання")
        ax.set_ylabel(label)
        ax.xaxis.set_major_formatter(lambda v, _: num(v))
    save(fig, "09_learning_curve.png")


def plot_centralized(exp2, exp4, sepolia):
    fig, (a, b) = plt.subplots(1, 2, figsize=(10, 4), gridspec_kw={"width_ratios": [1, 1.25]})
    a.boxplot([exp4["centralized_raw_ms"], exp4["blockchain_raw_ms"]], tick_labels=["Сервер і база", "Локальний блокчейн"], showfliers=False, widths=0.5)
    a.set_ylim(0)
    a.set_ylabel("Повний цикл заявки, мс")
    times = {t["step"]: t for t in sepolia["transactions"]}
    sep = (times["attachRecommendation"]["interval_sec"] + times["approveRequest"]["interval_sec"]) * 1000
    data = [("Сервер і база", exp4["centralized_cycle_ms"]["mean"]), ("Локальний блокчейн", exp4["blockchain_cycle_ms"]["mean"]), ("Те саме з опитуванням\nоракула кожні 2 с", exp2["e2e_ms"]["total"]["mean"]), ("Sepolia, один прохід ЛР 2", sep)]
    y = np.arange(len(data))[::-1]
    b.barh(y, [v for _, v in data])
    for yi, (_, v) in zip(y, data):
        b.text(v * 1.2, yi, f"{dec(v, 0)} мс" if v < 1000 else f"{dec(v / 1000, 0)} с", va="center")
    b.set_yticks(y, [k for k, _ in data])
    b.set_xscale("log")
    b.set_xlim(1, 600000)
    b.set_xlabel("Середній час, мс (логарифмічна шкала)")
    save(fig, "10_centralized_vs_blockchain.png")


def plot_cost(exp1):
    fig, ax = plt.subplots(figsize=(8, 3.8))
    rows = exp1["costs"]
    y = np.arange(len(rows))[::-1]
    ax.barh(y, [r["month_usd"] for r in rows])
    for yi, r in zip(y, rows):
        ax.text(r["month_usd"] * 1.15, yi, num(r["month_usd"]), va="center")
    ax.set_yticks(y, [r["network"] for r in rows])
    ax.set_xscale("log")
    ax.set_xlim(10, 600000)
    ax.set_xlabel("Газ за місяць, доларів (логарифмічна шкала)")
    save(fig, "11_monthly_cost.png")


def plot_access_attack(ml):
    d = ml["access_attack"]
    fig, ax = plt.subplots(figsize=(7, 4))
    x = range(4)
    ax.plot(x, pct(d["success_by_changes"]), "-o", label="без захисту")
    ax.plot(x, pct(d["consistency_check"]["aware_attack_by_changes"]), "--s", label="перевірка пар ознак")
    ax.plot(x, pct(d["adversarial_training"]["success_by_changes"]), ":^", label="навчання на підробках")
    ax.set_xticks(x)
    ax.set_ylim(0, 100)
    ax.set_xlabel("Скільки ознак профілю змінив заявник")
    ax.set_ylabel("Модель радить схвалити, %")
    ax.legend(loc="lower right")
    save(fig, "12_access_attack.png")


def plot_anomaly_attack(ml):
    rows = ml["anomaly_attack"]["by_caution"]
    fig, ax = plt.subplots(figsize=(7, 4))
    x = [r["requests_per_hour"] for r in rows]
    ax.plot(x, pct(r["missed_model"] for r in rows), "-o", label="Isolation Forest")
    ax.plot(x, pct(r["missed_model_and_limits"] for r in rows), "--s", label="Isolation Forest і межі")
    ax.invert_xaxis()
    ax.set_xlabel("Середня кількість запитів за годину під час атаки")
    ax.set_ylabel("Непомічених атак, %")
    ax.legend()
    save(fig, "13_anomaly_attack.png")


def plot_versions(ml):
    v = ml["versions"]
    keys = [("roc_auc", "ROC-AUC"), ("pr_auc_risk", "PR-AUC"), ("f1_macro", "F1-macro"), ("recall_risk", "Recall"), ("precision_risk", "Precision")]
    fig, ax = plt.subplots(figsize=(8, 4))
    x = np.arange(len(keys))
    for shift, name, label in ((-0.2, "v1", "v1, логістична регресія"), (0.2, "v2", "v2, HistGB")):
        vals = [v[name]["metrics"][k] for k, _ in keys]
        ax.bar(x + shift, vals, 0.4, label=label)
        for xi, val in zip(x + shift, vals):
            ax.text(xi, val + 0.012, dec(val, 3), ha="center", fontsize=9)
    ax.set_xticks(x, [label for _, label in keys])
    ax.set_ylim(0, 0.9)
    ax.set_ylabel("Значення метрики на тесті")
    ax.legend()
    save(fig, "14_model_versions.png")


def main() -> None:
    exp1, exp2, exp3 = load("exp1_blockchain_gas.json"), load("exp2_load_e2e.json"), load("exp3_ml_robustness.json")
    exp4, ml, sepolia = load("exp4_centralized_vs_bc.json"), load("exp6_ml_part.json"), load("sepolia_lr2_transactions.json")
    plot_latency(exp1, sepolia)
    plot_gas(exp1)
    plot_api_load(exp2)
    plot_bottleneck(exp2)
    plot_e2e(exp2)
    plot_models(exp3)
    plot_access_noise(exp3)
    plot_anomaly_noise(exp3)
    plot_learning_curve(exp3)
    plot_centralized(exp2, exp4, sepolia)
    plot_cost(exp1)
    plot_access_attack(ml)
    plot_anomaly_attack(ml)
    plot_versions(ml)


if __name__ == "__main__":
    main()
