import { useState } from "react";
import { DecisionRecord, OnChainRequest, ResourceItem } from "../types";
import { shortHex } from "../errors";
import { DecisionCard } from "./DecisionCard";

interface Props {
  account: string | null;
  isResourceOwner: boolean;
  resources: ResourceItem[];
  requests: OnChainRequest[];
  decisionsMap: Record<number, DecisionRecord>;
  busyAction: string | null;
  onApprove: (requestId: number) => Promise<void>;
  onReject: (requestId: number, reason: string) => Promise<void>;
}

const STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: "Очікує ML", cls: "pill-warn" },
  RECOMMENDED: { label: "На розгляді", cls: "pill-info" },
  APPROVED: { label: "Схвалено", cls: "pill-ok" },
  REJECTED: { label: "Відхилено", cls: "pill-danger" },
  CANCELLED: { label: "Скасовано", cls: "" },
  EXPIRED: { label: "Прострочено", cls: "" },
};

export function OwnerPanel({
  account,
  isResourceOwner,
  resources,
  requests,
  decisionsMap,
  busyAction,
  onApprove,
  onReject,
}: Props) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState("Недостатнє обґрунтування доступу");

  const selectedReq =
    requests.find((r) => r.requestId === selectedId) ||
    requests.find((r) => r.status === "RECOMMENDED") ||
    requests[0] ||
    null;

  const getResourceName = (resId: string) =>
    resources.find((r) => r.resource_id.toLowerCase() === resId.toLowerCase())?.name || shortHex(resId);

  return (
    <div className="stack-lg">
      {account && !isResourceOwner && (
        <div className="notice notice-warn">
          Поточна роль не є власником ресурсів — дії погодження будуть відхилені контрактом.
        </div>
      )}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Черга запитів</h2>
          <span className="muted">{requests.length}</span>
        </div>

        {requests.length === 0 ? (
          <div className="empty-state">Черга порожня.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Заявник</th>
                  <th>Ресурс</th>
                  <th>Статус</th>
                  <th>ML</th>
                  <th>Впевненість</th>
                  <th className="text-right">Рішення</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((req) => {
                  const st = STATUS_LABELS[req.status] || { label: req.status, cls: "" };
                  const isSel = selectedReq?.requestId === req.requestId;
                  return (
                    <tr
                      key={req.requestId}
                      className={`clickable ${isSel ? "row-selected" : ""}`}
                      onClick={() => setSelectedId(req.requestId)}
                    >
                      <td className="mono font-medium">#{req.requestId}</td>
                      <td className="mono text-[12px] text-[#52525b]">{shortHex(req.applicant, 6, 4)}</td>
                      <td>{getResourceName(req.resourceId)}</td>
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
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="btn-row justify-end">
                          {req.status === "RECOMMENDED" && (
                            <button
                              className="btn btn-sm btn-success"
                              disabled={!account || busyAction !== null}
                              onClick={() => onApprove(req.requestId)}
                            >
                              {busyAction === `approve-${req.requestId}` && <span className="spinner" />}
                              Схвалити
                            </button>
                          )}
                          {(req.status === "PENDING" || req.status === "RECOMMENDED") && (
                            <button
                              className="btn btn-sm btn-danger-ghost"
                              disabled={!account || busyAction !== null}
                              onClick={() => onReject(req.requestId, rejectReason)}
                            >
                              {busyAction === `reject-${req.requestId}` && <span className="spinner" />}
                              Відхилити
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

        {requests.some((r) => r.status === "PENDING" || r.status === "RECOMMENDED") && (
          <div className="mt-4 pt-3.5 border-t border-[#f0efed] flex items-center gap-3 flex-wrap">
            <label className="text-[12.5px] font-medium text-[#52525b] shrink-0">Причина відмови:</label>
            <input
              className="form-input flex-1 min-w-[240px]"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
          </div>
        )}
      </section>

      {selectedReq && (
        <DecisionCard
          request={selectedReq}
          decision={decisionsMap[selectedReq.requestId] || null}
          resourceName={getResourceName(selectedReq.resourceId)}
        />
      )}
    </div>
  );
}
