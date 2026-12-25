import json
from pathlib import Path

import matplotlib.pyplot as plt

DOCS_DIR = Path(__file__).resolve().parent.parent / "docs"
METRICS_PATH = DOCS_DIR / "gas_metrics.json"


def fmt(value: float) -> str:
    return f"{value:,}".replace(",", " ")


def plot_gas_by_function(data: dict) -> None:
    items = sorted(data["functions"], key=lambda x: x["gasUsed"])
    labels = [f"{item['contract']}.{item['functionName']}" for item in items]
    values = [item["gasUsed"] for item in items]

    fig, ax = plt.subplots(figsize=(9, 7.6))
    bars = ax.barh(labels, values, height=0.7)
    ax.set_xlabel("Газ")
    ax.set_xlim(0, max(values) * 1.13)
    ax.margins(y=0.01)
    ax.tick_params(axis="y", labelsize=8.5)
    ax.xaxis.set_major_formatter(lambda v, _: fmt(int(v)))
    ax.bar_label(bars, labels=[fmt(v) for v in values], padding=3, fontsize=8.5)

    fig.tight_layout()
    fig.savefig(DOCS_DIR / "gas_by_function.png", dpi=200)
    plt.close(fig)


def plot_optimization_comparison(data: dict) -> None:
    opts = data["optimizations"]
    x = range(len(opts))
    width = 0.36

    fig, ax = plt.subplots(figsize=(8, 4.2))
    before = ax.bar([i - width / 2 for i in x], [o["beforeGas"] for o in opts], width, label="до оптимізації", color="lightgray", edgecolor="black", linewidth=0.8)
    after = ax.bar([i + width / 2 for i in x], [o["afterGas"] for o in opts], width, label="після оптимізації")
    ax.set_ylabel("Газ")
    ax.set_xticks(list(x), [o["operation"] for o in opts])
    ax.set_ylim(0, max(o["beforeGas"] for o in opts) * 1.12)
    ax.yaxis.set_major_formatter(lambda v, _: fmt(int(v)))
    for bars in (before, after):
        ax.bar_label(bars, labels=[fmt(int(b.get_height())) for b in bars], padding=3, fontsize=9)
    ax.legend()

    fig.tight_layout()
    fig.savefig(DOCS_DIR / "gas_optimization.png", dpi=200)
    plt.close(fig)


def plot_l1_vs_l2(data: dict) -> None:
    rows = data["mainScenario"]["networksComparison"][::-1]
    values = [row["usd"] for row in rows]

    fig, ax = plt.subplots(figsize=(8, 3.6))
    bars = ax.barh([row["network"] for row in rows], values, height=0.6)
    ax.set_xscale("log")
    ax.set_xlabel("Вартість сценарію, доларів (логарифмічна шкала)")
    ax.set_xlim(0.002, max(values) * 4)
    ax.xaxis.set_major_formatter(lambda v, _: f"{v:g}".replace(".", ","))
    ax.bar_label(bars, labels=[(f"{v:.2f}" if v > 0.5 else f"{v:.3f}").replace(".", ",") for v in values], padding=4)

    fig.tight_layout()
    fig.savefig(DOCS_DIR / "l1_vs_l2_cost.png", dpi=200)
    plt.close(fig)


def main() -> None:
    data = json.loads(METRICS_PATH.read_text(encoding="utf-8"))
    plot_gas_by_function(data)
    plot_optimization_comparison(data)
    plot_l1_vs_l2(data)
    print("Графіки збережено в", DOCS_DIR)


if __name__ == "__main__":
    main()
