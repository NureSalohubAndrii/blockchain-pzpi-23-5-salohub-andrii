import { useEffect, useState } from "react";
import { api } from "../api";
import { shortHex } from "../errors";

export function MonitorPanel() {
  const [status, setStatus] = useState<{
    blockchain_connected: boolean;
    block_number: number | null;
    oracle_alive: boolean;
    oracle_state: Record<string, unknown>;
  } | null>(null);
  const [events, setEvents] = useState<{
    chain_events: Array<{
      contract: string;
      event: string;
      block_number: number;
      tx_hash: string;
      args: Record<string, unknown>;
    }>;
    oracle_logs: Array<Record<string, unknown>>;
  }>({ chain_events: [], oracle_logs: [] });
  const [drift, setDrift] = useState<{
    source: string;
    score_psi: number;
    max_psi: number;
    ks_statistic: number;
    status: string;
    alert: string;
    top_drifted_features: Array<{ feature: string; psi: number; status: string }>;
  } | null>(null);
  const [models, setModels] = useState<
    Array<{
      family: string;
      test_metrics: Record<string, number>;
      cv_5fold: Record<string, number>;
      train_time_sec: number;
      predict_latency_ms: number;
      model_size_kb: number;
    }>
  >([]);
  const [simulateDrift, setSimulateDrift] = useState(false);

  const loadAll = async (sim: boolean) => {
    try {
      const [st, ev, dr, md] = await Promise.all([
        api.getMonitorStatus(),
        api.getMonitorEvents(),
        api.getDrift(sim),
        api.getModels(),
      ]);
      setStatus(st);
      setEvents(ev);
      setDrift(dr);
      setModels(md.summary.models || []);
    } catch {
      return;
    }
  };

  useEffect(() => {
    loadAll(simulateDrift);
    const timer = setInterval(() => loadAll(simulateDrift), 5000);
    return () => clearInterval(timer);
  }, [simulateDrift]);

  return (
    <div className="stack-lg">
      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">Блокчейн</span>
          <span
            className="kpi-value"
            style={{ color: status?.blockchain_connected ? "var(--success)" : "var(--danger)" }}
          >
            {status?.blockchain_connected ? `Блок #${status.block_number}` : "Офлайн"}
          </span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Оракул</span>
          <span
            className="kpi-value"
            style={{ color: status?.oracle_alive ? "var(--success)" : "var(--warning)" }}
          >
            {status?.oracle_alive ? "Активний" : "Очікування"}
          </span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Оброблено</span>
          <span className="kpi-value">{String(status?.oracle_state?.total_processed ?? 0)}</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Дрейф (PSI)</span>
          <span
            className="kpi-value"
            style={{
              color:
                drift?.status === "NO_DATA"
                  ? "var(--warning)"
                  : drift?.status === "CRITICAL"
                  ? "var(--danger)"
                  : drift?.status === "WARNING"
                  ? "var(--warning)"
                  : "var(--success)",
            }}
          >
            {drift ? (drift.status === "NO_DATA" ? "Мало даних" : `${drift.status} · ${drift.max_psi}`) : "—"}
          </span>
        </div>
      </div>

      {drift && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Дрейф даних</h2>
            <button
              className={`btn btn-sm ${simulateDrift ? "btn-secondary" : "btn-primary"}`}
              onClick={() => setSimulateDrift((v) => !v)}
            >
              {simulateDrift ? "Реальні дані" : "Симулювати дрейф"}
            </button>
          </div>

          <div
            className={`notice ${
              drift.status === "CRITICAL"
                ? "notice-danger"
                : drift.status === "WARNING"
                ? "notice-warn"
                : drift.status === "NO_DATA"
                ? ""
                : "notice-ok"
            }`}
          >
            <span className="font-medium">{drift.alert}</span>{" "}
            {drift.status !== "NO_DATA" && (
              <span className="mono text-[12px] opacity-80">
                (Score PSI: {drift.score_psi} · KS: {drift.ks_statistic})
              </span>
            )}
          </div>

          {drift.top_drifted_features.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ознака</th>
                  <th>PSI</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {drift.top_drifted_features.slice(0, 6).map((f) => (
                  <tr key={f.feature}>
                    <td className="mono text-[12px]">{f.feature}</td>
                    <td className="mono">{f.psi}</td>
                    <td>
                      <span
                        className={`pill ${
                          f.status === "CRITICAL"
                            ? "pill-danger"
                            : f.status === "WARNING"
                            ? "pill-warn"
                            : "pill-ok"
                        }`}
                      >
                        <span className="pill-dot" />
                        {f.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </section>
      )}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Порівняння моделей</h2>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Сімейство</th>
                <th>ROC-AUC</th>
                <th>PR-AUC</th>
                <th>F1-macro</th>
                <th>5-Fold CV</th>
                <th>Час</th>
                <th>Розмір</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.family}>
                  <td className="font-medium">{m.family}</td>
                  <td className="mono">{m.test_metrics.roc_auc}</td>
                  <td className="mono">{m.test_metrics.pr_auc_risk}</td>
                  <td className="mono">{m.test_metrics.f1_macro}</td>
                  <td className="mono">
                    {m.cv_5fold.roc_auc_mean} ± {m.cv_5fold.roc_auc_std}
                  </td>
                  <td className="mono">{m.train_time_sec} с</td>
                  <td className="mono">{m.model_size_kb} KB</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="panel-grid">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Події контракту</h2>
            <span className="muted">{events.chain_events.length}</span>
          </div>

          <div className="event-feed">
            {events.chain_events.length === 0 ? (
              <div className="empty-state">Подій ще немає.</div>
            ) : (
              events.chain_events.slice(0, 12).map((e, idx) => (
                <div key={`${e.tx_hash}-${idx}`} className="event-item">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#18181b]">{e.event}</span>
                    <span className="mono muted">#{e.block_number}</span>
                  </div>
                  <div className="muted mt-0.5">
                    {e.contract} · <span className="mono">{shortHex(e.tx_hash, 8, 6)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Журнал оракула</h2>
            <span className="muted">{events.oracle_logs.length}</span>
          </div>

          <div className="event-feed">
            {events.oracle_logs.length === 0 ? (
              <div className="empty-state">Журнал порожній.</div>
            ) : (
              events.oracle_logs.slice(0, 12).map((log, idx) => (
                <div key={idx} className="event-item">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[#18181b]">{String(log.action || "LOG")}</span>
                    <span className="mono muted">{String(log.timestamp || "").slice(11, 19)}</span>
                  </div>
                  <div className="muted mt-0.5 truncate">
                    {log.request_id
                      ? `Запит #${log.request_id} · ${log.verdict} (${(Number(log.confidence_bps) / 100).toFixed(1)}%)`
                      : String(log.model_version || log.error || "OK")}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
