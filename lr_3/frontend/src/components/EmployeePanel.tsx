import { useState } from "react";
import { OnChainRequest, ResourceItem, RiskPreset } from "../types";
import { shortHex } from "../errors";

interface Props {
  account: string | null;
  resources: ResourceItem[];
  riskPresets: Record<string, RiskPreset>;
  requests: OnChainRequest[];
  accessMap: Record<string, { active: boolean; expiresAt: number }>;
  isRestricted: boolean;
  busyAction: string | null;
  onSubmitRequest: (resource: ResourceItem, durationDays: number, presetKey: string) => Promise<void>;
  onCancelRequest: (requestId: number) => Promise<void>;
  onSendTelemetry: (anomalous: boolean) => Promise<void>;
  onSelectDecision: (requestId: number) => void;
}

const PRESET_SHORT: Record<string, string> = {
  standard: "Стандартний",
  high_risk: "Високий ризик",
  cold_start: "Новий ресурс",
};

const STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: "Очікує ML", cls: "pill-warn" },
  RECOMMENDED: { label: "На погодженні", cls: "pill-info" },
  APPROVED: { label: "Схвалено", cls: "pill-ok" },
  REJECTED: { label: "Відхилено", cls: "pill-danger" },
  CANCELLED: { label: "Скасовано", cls: "" },
  EXPIRED: { label: "Прострочено", cls: "" },
};

export function EmployeePanel({
  account,
  resources,
  riskPresets,
  requests,
  accessMap,
  isRestricted,
  busyAction,
  onSubmitRequest,
  onCancelRequest,
  onSendTelemetry,
  onSelectDecision,
}: Props) {
  const [selectedKey, setSelectedKey] = useState(resources[0]?.key || "PROD_DB_ANALYTICS");
  const [durationDays, setDurationDays] = useState(7);
  const [presetKey, setPresetKey] = useState("standard");

  const selectedResource = resources.find((r) => r.key === selectedKey) || resources[0];
  const myRequests = requests.filter((r) => account && r.applicant.toLowerCase() === account.toLowerCase());

  return (
    <div className="stack-lg">
      <div className="panel-grid">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Новий запит</h2>
          </div>

          {isRestricted && (
            <div className="notice notice-danger">Акаунт у карантині — нові запити заблоковано.</div>
          )}

          <div className="form-group">
            <label>Ресурс</label>
            <select className="form-input" value={selectedKey} onChange={(e) => setSelectedKey(e.target.value)}>
              {resources.map((res) => (
                <option key={res.key} value={res.key}>
                  {res.name} · {res.department}
                </option>
              ))}
            </select>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label>Строк (днів)</label>
              <input
                className="form-input mono"
                type="number"
                min={1}
                max={30}
                value={durationDays}
                onChange={(e) => setDurationDays(Number(e.target.value))}
              />
            </div>

            <div className="form-group">
              <label>Профіль запиту</label>
              <select className="form-input" value={presetKey} onChange={(e) => setPresetKey(e.target.value)}>
                {Object.keys(riskPresets).map((key) => (
                  <option key={key} value={key}>
                    {PRESET_SHORT[key] || riskPresets[key].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            className="btn btn-primary w-full"
            disabled={!account || !selectedResource || busyAction !== null}
            onClick={() => selectedResource && onSubmitRequest(selectedResource, durationDays, presetKey)}
          >
            {busyAction === "submit" && <span className="spinner" />}
            Подати запит
          </button>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Права доступу</h2>
          </div>

          <div className="list-stack">
            {resources.map((res) => {
              const state = accessMap[res.resource_id.toLowerCase()];
              return (
                <div key={res.key} className="list-row">
                  <div>
                    <div className="font-medium text-[13.5px] text-[#18181b]">{res.name}</div>
                    <div className="muted">{res.department}</div>
                  </div>
                  {state?.active ? (
                    <span className="pill pill-ok">
                      <span className="pill-dot" />
                      До {new Date(state.expiresAt * 1000).toLocaleDateString("uk-UA")}
                    </span>
                  ) : (
                    <span className="pill">Немає</span>
                  )}
                </div>
              );
            })}
          </div>

          <hr className="divider" />

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[13px] font-medium text-[#52525b]">Перевірка сесії</span>
            <div className="btn-row">
              <button
                className="btn btn-sm btn-secondary"
                disabled={!account || busyAction !== null}
                onClick={() => onSendTelemetry(false)}
              >
                {busyAction === "tel-norm" && <span className="spinner" />}
                Звичайна
              </button>
              <button
                className="btn btn-sm btn-danger-ghost"
                disabled={!account || busyAction !== null}
                onClick={() => onSendTelemetry(true)}
              >
                {busyAction === "tel-anom" && <span className="spinner" />}
                Аномалія
              </button>
            </div>
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Мої запити</h2>
          <span className="muted">{myRequests.length}</span>
        </div>

        {myRequests.length === 0 ? (
          <div className="empty-state">
            {account ? "Запитів ще немає." : "Підключіть гаманець, щоб переглянути або створити запит."}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Ресурс</th>
                  <th>Статус</th>
                  <th>ML-оцінка</th>
                  <th>Впевненість</th>
                  <th className="text-right">Дії</th>
                </tr>
              </thead>
              <tbody>
                {myRequests.map((req) => {
                  const res = resources.find((r) => r.resource_id.toLowerCase() === req.resourceId.toLowerCase());
                  const st = STATUS_LABELS[req.status] || { label: req.status, cls: "" };
                  return (
                    <tr key={req.requestId}>
                      <td className="mono font-medium">#{req.requestId}</td>
                      <td>{res?.name || shortHex(req.resourceId)}</td>
                      <td>
                        <span className={`pill ${st.cls}`}>
                          <span className="pill-dot" />
                          {st.label}
                        </span>
                      </td>
                      <td>
                        {req.recommendation === "APPROVE" ? (
                          <span className="pill pill-ok">Approve</span>
                        ) : req.recommendation === "REJECT" ? (
                          <span className="pill pill-danger">Reject</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="mono">
                        {req.confidenceScore > 0 ? `${(req.confidenceScore / 100).toFixed(1)}%` : "—"}
                      </td>
                      <td>
                        <div className="btn-row justify-end">
                          <button className="btn btn-sm btn-secondary" onClick={() => onSelectDecision(req.requestId)}>
                            Деталі
                          </button>
                          {req.status === "PENDING" && (
                            <button
                              className="btn btn-sm btn-danger-ghost"
                              disabled={busyAction !== null}
                              onClick={() => onCancelRequest(req.requestId)}
                            >
                              {busyAction === `cancel-${req.requestId}` && <span className="spinner" />}
                              Скасувати
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
