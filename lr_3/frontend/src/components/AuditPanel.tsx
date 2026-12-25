import { useEffect, useState } from "react";
import { DecisionRecord, OnChainIncident, OnChainRequest, RegisteredModelItem, ResourceItem } from "../types";
import { shortHex } from "../errors";
import { DecisionCard } from "./DecisionCard";

interface Props {
  requests: OnChainRequest[];
  incidents: OnChainIncident[];
  registeredModels: RegisteredModelItem[];
  decisionsMap: Record<number, DecisionRecord>;
  resources: ResourceItem[];
  initialSelectedId: number | null;
}

export function AuditPanel({
  requests,
  incidents,
  registeredModels,
  decisionsMap,
  resources,
  initialSelectedId,
}: Props) {
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);

  useEffect(() => {
    if (initialSelectedId !== null) {
      setSelectedId(initialSelectedId);
    }
  }, [initialSelectedId]);

  const activeReq =
    requests.find((r) => r.requestId === (selectedId ?? initialSelectedId)) || requests[0] || null;

  const getResourceName = (resId: string) =>
    resources.find((r) => r.resource_id.toLowerCase() === resId.toLowerCase())?.name || shortHex(resId);

  return (
    <div className="stack-lg">
      {activeReq && (
        <DecisionCard
          request={activeReq}
          decision={decisionsMap[activeReq.requestId] || null}
          resourceName={getResourceName(activeReq.resourceId)}
        />
      )}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Реєстр моделей</h2>
          <span className="muted">{registeredModels.length}</span>
        </div>

        {registeredModels.length === 0 ? (
          <div className="empty-state">Зареєстрованих моделей немає.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Контракт</th>
                  <th>Тип</th>
                  <th>Хеш (keccak256)</th>
                  <th>Дата</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {registeredModels.map((m) => (
                  <tr key={`${m.contract}-${m.modelVersion}`}>
                    <td>{m.contract}</td>
                    <td className="mono font-medium text-[12px]">{m.modelType}</td>
                    <td className="mono text-[12px]" title={m.modelVersion}>
                      {shortHex(m.modelVersion, 12, 8)}
                    </td>
                    <td className="muted">{new Date(m.registeredAt * 1000).toLocaleString("uk-UA")}</td>
                    <td>
                      <span className="pill pill-ok">
                        <span className="pill-dot" />
                        {m.active ? "Активна" : "Архів"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Журнал запитів</h2>
          <span className="muted">{requests.length}</span>
        </div>

        {requests.length === 0 ? (
          <div className="empty-state">Записів немає.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Заявник</th>
                  <th>Ресурс</th>
                  <th>ML</th>
                  <th>Впевненість</th>
                  <th>Хеш даних</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((req) => (
                  <tr
                    key={req.requestId}
                    className={`clickable ${activeReq?.requestId === req.requestId ? "row-selected" : ""}`}
                    onClick={() => setSelectedId(req.requestId)}
                  >
                    <td className="mono font-medium">#{req.requestId}</td>
                    <td className="mono text-[12px] text-[#52525b]">{shortHex(req.applicant, 6, 4)}</td>
                    <td>{getResourceName(req.resourceId)}</td>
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
                    <td className="mono text-[12px]" title={req.inputDataHash}>
                      {shortHex(req.inputDataHash, 8, 6)}
                    </td>
                    <td>
                      <span className="pill">{req.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {incidents.length > 0 && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Інциденти аномалій</h2>
            <span className="muted">{incidents.length}</span>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Користувач</th>
                  <th>Ризик</th>
                  <th>Хеш даних</th>
                  <th>Стан</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => (
                  <tr key={inc.incidentId}>
                    <td className="mono font-medium">#{inc.incidentId}</td>
                    <td className="mono text-[12px] text-[#52525b]">{shortHex(inc.user, 6, 4)}</td>
                    <td className="mono">{(inc.anomalyScore / 100).toFixed(1)}%</td>
                    <td className="mono text-[12px]" title={inc.inputDataHash}>
                      {shortHex(inc.inputDataHash, 8, 6)}
                    </td>
                    <td>
                      <span className={`pill ${inc.resolved ? "pill-ok" : "pill-danger"}`}>
                        <span className="pill-dot" />
                        {inc.resolved ? "Знято" : "Карантин"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
