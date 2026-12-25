import { DecisionRecord, OnChainRequest } from "../types";
import { api } from "../api";
import { shortHex } from "../errors";

interface Props {
  request: OnChainRequest;
  decision: DecisionRecord | null;
  resourceName: string;
}

export function DecisionCard({ request, decision, resourceName }: Props) {
  const verdict = request.recommendation !== "NONE" ? request.recommendation : decision?.verdict || "PENDING";
  const confidencePct =
    request.confidenceScore > 0
      ? `${(request.confidenceScore / 100).toFixed(1)}%`
      : decision?.confidence_pct
      ? `${decision.confidence_pct.toFixed(1)}%`
      : "—";
  const factors = decision?.top_factors || [];
  const maxAbs = Math.max(0.05, ...factors.map((f) => Math.abs(f.impact)));

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h3 className="card-title">Запит #{request.requestId} · {resourceName}</h3>
          <div className="muted mono mt-0.5">{shortHex(request.applicant, 8, 6)}</div>
          <div className="muted mt-0.5">Відсоток – це оцінка моделі, а не ймовірність того, що порада правильна</div>
        </div>

        <div className="btn-row">
          <span
            className={`pill ${
              verdict === "APPROVE" ? "pill-ok" : verdict === "REJECT" ? "pill-danger" : "pill-warn"
            }`}
          >
            <span className="pill-dot" />
            {verdict}
          </span>
          <span className="pill mono">{confidencePct}</span>
        </div>
      </div>

      <div className="meta-grid">
        <div className="meta-item">
          <span className="kpi-label">Модель</span>
          <span className="text-[13px] font-medium text-[#18181b]">
            {decision?.model_family || "HistGradientBoosting"}
          </span>
        </div>
        <div className="meta-item">
          <span className="kpi-label">Версія (ONNX)</span>
          <span className="mono text-[12px] text-[#18181b]" title={request.modelVersion}>
            {shortHex(request.modelVersion, 10, 6)}
          </span>
        </div>
        <div className="meta-item">
          <span className="kpi-label">Хеш даних</span>
          <span className="mono text-[12px] text-[#18181b]" title={request.inputDataHash}>
            {shortHex(request.inputDataHash, 10, 6)}
          </span>
        </div>
        <div className="meta-item">
          <span className="kpi-label">Транзакція</span>
          {decision?.tx_hash ? (
            <a
              className="mono text-[12px] text-[#0f766e] underline"
              href={`${api.baseUrl}/api/tx/${decision.tx_hash}`}
              target="_blank"
              rel="noreferrer"
              title={decision.tx_hash}
            >
              {shortHex(decision.tx_hash, 10, 6)}
            </a>
          ) : (
            <span className="mono text-[12px] text-[#18181b]">—</span>
          )}
        </div>
      </div>

      <div>
        <div className="text-[12.5px] font-medium text-[#52525b] mb-2.5">Вплив ознак</div>
        {factors.length === 0 ? (
          <div className="muted">Очікується обробка оракулом.</div>
        ) : (
          <div className="factors-list">
            {factors.map((f) => {
              const widthPct = Math.min(100, Math.round((Math.abs(f.impact) / maxAbs) * 100));
              const positive = f.impact >= 0;
              return (
                <div key={f.feature} className="factor-row">
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#18181b] truncate">{f.label}</div>
                    <div className="mono text-[11px] text-[#71717a]">{f.value}</div>
                  </div>
                  <div className="factor-bar-wrap">
                    <div
                      className={`factor-bar ${positive ? "bar-approve" : "bar-reject"}`}
                      style={{ width: `${Math.max(6, widthPct)}%` }}
                    />
                  </div>
                  <span
                    className="mono text-[12px] font-semibold text-right"
                    style={{ color: positive ? "var(--accent)" : "var(--danger)" }}
                  >
                    {positive ? "+" : ""}
                    {(f.impact * 100).toFixed(1)}%
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
