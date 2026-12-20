import json
from pathlib import Path
import matplotlib.pyplot as plt

DOCS_DIR = Path(__file__).resolve().parent.parent / "docs"
METRICS_PATH = DOCS_DIR / "gas_metrics.json"


def plot_gas_by_function(data: dict) -> None:
    items = sorted(data["functions"], key=lambda x: x["gasUsed"])
    labels = [f"{item['contract'].replace('AccessControlManager', 'ACM').replace('AccessRequestManager', 'ARM').replace('AuditAndRestrictionOracle', 'Audit')}.{item['functionName']}" for item in items]
    values = [item["gasUsed"] for item in items]

    fig, ax = plt.subplots(figsize=(11, 6.5))
    bars = ax.barh(labels, values, color="#2563EB", edgecolor="#1E3A8A", linewidth=0.6)
    ax.set_xlabel("Gas Used")
    ax.set_title("Gas Consumption by State-Changing Function (Solidity 0.8.24)")
    ax.grid(axis="x", linestyle="--", alpha=0.4)
    ax.set_xlim(0, max(values) * 1.18)

    for bar, val in zip(bars, values):
        ax.text(val + max(values) * 0.015, bar.get_y() + bar.get_height() / 2, f"{val:,}", va="center", fontsize=9)

    plt.tight_layout()
    plt.savefig(DOCS_DIR / "gas_by_function.png", dpi=160)
    plt.close()


def plot_optimization_comparison(data: dict) -> None:
    opts = data["optimizations"]
    labels = [opt["operation"].split(" (")[0] for opt in opts]
    before = [opt["beforeGas"] for opt in opts]
    after = [opt["afterGas"] for opt in opts]

    x = range(len(labels))
    width = 0.36

    fig, ax = plt.subplots(figsize=(9, 5))
    b1 = ax.bar([i - width / 2 for i in x], before, width, label="Before Optimization", color="#EF4444")
    b2 = ax.bar([i + width / 2 for i in x], after, width, label="After Optimization", color="#10B981")

    ax.set_ylabel("Gas Used")
    ax.set_title("Gas Optimization Comparison (Before vs After)")
    ax.set_xticks(list(x))
    ax.set_xticklabels(labels)
    ax.legend()
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    ax.set_ylim(0, max(before) * 1.18)

    for bar in b1:
        h = bar.get_height()
        ax.text(bar.get_x() + bar.get_width() / 2, h + max(before) * 0.015, f"{h:,}", ha="center", fontsize=9)
    for bar, opt in zip(b2, opts):
        h = bar.get_height()
        ax.text(bar.get_x() + bar.get_width() / 2, h + max(before) * 0.015, f"{h:,}\n(-{opt['savedPercent']}%)", ha="center", fontsize=8.5, fontweight="bold")

    plt.tight_layout()
    plt.savefig(DOCS_DIR / "gas_optimization.png", dpi=160)
    plt.close()


def plot_l1_vs_l2(data: dict) -> None:
    rows = data["mainScenario"]["networksComparison"]
    labels = [row["network"] for row in rows]
    usd_values = [row["usd"] for row in rows]
    colors = ["#DC2626" if "L1" in label else "#059669" for label in labels]

    fig, ax = plt.subplots(figsize=(10, 5.2))
    bars = ax.barh(labels, usd_values, color=colors)
    ax.set_xscale("log")
    ax.set_xlabel("Main Scenario Cost (USD, log scale)")
    ax.set_title(f"Main Scenario Cost Comparison: Ethereum L1 vs Layer 2 ({data['mainScenario']['totalGas']:,} gas)")
    ax.grid(axis="x", linestyle="--", alpha=0.4)
    ax.set_xlim(min(usd_values) * 0.4, max(usd_values) * 4.5)

    for bar, val in zip(bars, usd_values):
        ax.text(val * 1.15, bar.get_y() + bar.get_height() / 2, f"${val:.4f}", va="center", fontsize=9)

    plt.tight_layout()
    plt.savefig(DOCS_DIR / "l1_vs_l2_cost.png", dpi=160)
    plt.close()


def main() -> None:
    data = json.loads(METRICS_PATH.read_text(encoding="utf-8"))
    plot_gas_by_function(data)
    plot_optimization_comparison(data)
    plot_l1_vs_l2(data)
    print("Generated gas charts in", DOCS_DIR)


if __name__ == "__main__":
    main()
