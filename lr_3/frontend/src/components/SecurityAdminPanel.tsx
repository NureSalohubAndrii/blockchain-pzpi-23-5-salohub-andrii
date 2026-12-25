import { useEffect, useState } from "react";
import { api } from "../api";
import { shortHex } from "../errors";
import { OnChainIncident, ResourceItem } from "../types";

interface Props {
  account: string | null;
  isSecurityAdmin: boolean;
  incidents: OnChainIncident[];
  resources: ResourceItem[];
  defaultEmployeeAddress: string;
  busyAction: string | null;
  onUnrestrictWithTotp: (incidentId: number, userAddress: string, code: string) => Promise<void>;
  onRevokeAccess: (userAddress: string, resourceId: string) => Promise<void>;
}

const REASON_LABELS: Record<number, string> = {
  1: "Нічний сплеск запитів",
  2: "Масове сканування ресурсів",
  3: "Висока частка помилок",
};

export function SecurityAdminPanel({
  account,
  isSecurityAdmin,
  incidents,
  resources,
  defaultEmployeeAddress,
  busyAction,
  onUnrestrictWithTotp,
  onRevokeAccess,
}: Props) {
  const [totpCode, setTotpCode] = useState("");
  const [demoCode, setDemoCode] = useState<string>("");
  const [revokeUser, setRevokeUser] = useState(defaultEmployeeAddress);
  const [revokeResId, setRevokeResId] = useState(resources[0]?.resource_id || "");

  const loadTotpCode = async () => {
    try {
      const info = await api.getTotpInfo();
      setDemoCode(info.current_demo_code ?? "");
    } catch {
      setDemoCode("");
    }
  };

  useEffect(() => {
    loadTotpCode();
    const timer = setInterval(loadTotpCode, 10000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (defaultEmployeeAddress && !revokeUser) {
      setRevokeUser(defaultEmployeeAddress);
    }
  }, [defaultEmployeeAddress, revokeUser]);

  useEffect(() => {
    if (resources.length > 0 && !revokeResId) {
      setRevokeResId(resources[0].resource_id);
    }
  }, [resources, revokeResId]);

  return (
    <div className="stack-lg">
      {account && !isSecurityAdmin && (
        <div className="notice notice-warn">
          Поточна роль не має прав адміністратора безпеки.
        </div>
      )}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Карантин і 2FA</h2>
          <div className="btn-row">
            <input
              className="form-input mono w-[150px] text-center tracking-widest"
              placeholder="6-значний код"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              maxLength={6}
            />
            {demoCode && (
              <button
                className="btn btn-sm btn-secondary mono"
                onClick={() => setTotpCode(demoCode)}
                title="Підставити поточний TOTP-код"
              >
                TOTP: {demoCode}
              </button>
            )}
          </div>
        </div>

        {incidents.length === 0 ? (
          <div className="empty-state">Активних інцидентів немає.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Користувач</th>
                  <th>Причина</th>
                  <th>Ризик</th>
                  <th>Статус</th>
                  <th className="text-right">Дія</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => (
                  <tr key={inc.incidentId}>
                    <td className="mono font-medium">#{inc.incidentId}</td>
                    <td className="mono text-[12px] text-[#52525b]">{shortHex(inc.user, 6, 4)}</td>
                    <td>{REASON_LABELS[inc.reasonCode] || `Код #${inc.reasonCode}`}</td>
                    <td className="mono">{(inc.anomalyScore / 100).toFixed(1)}%</td>
                    <td>
                      <span className={`pill ${inc.resolved ? "pill-ok" : "pill-danger"}`}>
                        <span className="pill-dot" />
                        {inc.resolved ? "Знято" : "Карантин"}
                      </span>
                    </td>
                    <td className="text-right">
                      {!inc.resolved && (
                        <button
                          className="btn btn-sm btn-primary"
                          disabled={!account || totpCode.length !== 6 || busyAction !== null}
                          onClick={() => onUnrestrictWithTotp(inc.incidentId, inc.user, totpCode)}
                        >
                          {busyAction === `totp-${inc.incidentId}` && <span className="spinner" />}
                          Розблокувати
                        </button>
                      )}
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
          <h2 className="card-title">Відкликання доступу</h2>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label>Адреса користувача</label>
            <input
              className="form-input mono"
              value={revokeUser}
              onChange={(e) => setRevokeUser(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label>Ресурс</label>
            <select
              className="form-input"
              value={revokeResId}
              onChange={(e) => setRevokeResId(e.target.value)}
            >
              {resources.map((r) => (
                <option key={r.key} value={r.resource_id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button
          className="btn btn-danger"
          disabled={!account || !revokeUser || !revokeResId || busyAction !== null}
          onClick={() => onRevokeAccess(revokeUser, revokeResId)}
        >
          {busyAction === "revoke" && <span className="spinner" />}
          Відкликати доступ
        </button>
      </section>
    </div>
  );
}
