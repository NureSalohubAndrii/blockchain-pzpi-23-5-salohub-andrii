import { useState } from "react";
import { api } from "../api";
import { formatError } from "../errors";
import { OnChainIncident, OnChainRequest } from "../types";

interface Props {
  requests: OnChainRequest[];
  incidents: OnChainIncident[];
}

export function IntegrityPanel({ requests, incidents }: Props) {
  const [targetType, setTargetType] = useState<"request" | "incident">("request");
  const [selectedId, setSelectedId] = useState<string>("");
  const [expectedHash, setExpectedHash] = useState<string>("");
  const [rawJson, setRawJson] = useState<string>("");
  const [result, setResult] = useState<{
    valid: boolean;
    computed_hash: string;
    expected_hash: string;
    status_label: string;
  } | null>(null);
  const [error, setError] = useState<string>("");

  const recommendedRequests = requests.filter(
    (r) => r.inputDataHash && r.inputDataHash !== "0x" + "0".repeat(64)
  );

  const loadRecord = async (type: "request" | "incident", idStr: string) => {
    setTargetType(type);
    setSelectedId(idStr);
    setResult(null);
    setError("");
    const idNum = Number(idStr);
    if (!idNum) return;

    const hash =
      type === "request"
        ? requests.find((r) => r.requestId === idNum)?.inputDataHash || ""
        : incidents.find((i) => i.incidentId === idNum)?.inputDataHash || "";

    setExpectedHash(hash);
    if (!hash || hash === "0x" + "0".repeat(64)) {
      setRawJson("");
      return;
    }
    try {
      const ev = await api.getEvidence(hash);
      setRawJson(ev.raw);
    } catch (err) {
      setError(formatError(err));
      setRawJson("");
    }
  };

  const handleVerify = async () => {
    setError("");
    try {
      const res = await api.verifyIntegrity({
        request_id: targetType === "request" && selectedId ? Number(selectedId) : undefined,
        incident_id: targetType === "incident" && selectedId ? Number(selectedId) : undefined,
        expected_hash: expectedHash || undefined,
        raw_json: rawJson || undefined,
      });
      setResult(res);
    } catch (err) {
      setError(formatError(err));
    }
  };

  const handleTamper = () => {
    if (!rawJson) return;
    if (rawJson.includes('"APPROVE"')) {
      setRawJson(rawJson.replace('"APPROVE"', '"REJECT"'));
    } else if (rawJson.includes('"REJECT"')) {
      setRawJson(rawJson.replace('"REJECT"', '"APPROVE"'));
    } else {
      setRawJson(rawJson + " ");
    }
    setResult(null);
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">Перевірка цілісності</h2>
      </div>

      <div className="form-row">
        <div className="form-group">
          <label>Запит</label>
          <select
            className="form-input"
            value={targetType === "request" ? selectedId : ""}
            onChange={(e) => loadRecord("request", e.target.value)}
          >
            <option value="">Оберіть запит</option>
            {recommendedRequests.map((r) => (
              <option key={r.requestId} value={r.requestId}>
                #{r.requestId} · {r.recommendation} ({r.status})
              </option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label>Інцидент</label>
          <select
            className="form-input"
            value={targetType === "incident" ? selectedId : ""}
            onChange={(e) => loadRecord("incident", e.target.value)}
          >
            <option value="">Оберіть інцидент</option>
            {incidents.map((i) => (
              <option key={i.incidentId} value={i.incidentId}>
                #{i.incidentId} · {(i.anomalyScore / 100).toFixed(1)}%
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="form-group">
        <label>Еталонний хеш у блокчейні</label>
        <input
          className="form-input mono"
          value={expectedHash}
          onChange={(e) => setExpectedHash(e.target.value)}
          placeholder="0x…"
        />
      </div>

      <div className="form-group">
        <label>JSON-доказ</label>
        <textarea
          className="form-input"
          rows={10}
          value={rawJson}
          onChange={(e) => {
            setRawJson(e.target.value);
            setResult(null);
          }}
        />
      </div>

      <div className="btn-row">
        <button className="btn btn-primary" disabled={!expectedHash || !rawJson} onClick={handleVerify}>
          Перевірити хеш
        </button>
        <button className="btn btn-danger-ghost" disabled={!rawJson} onClick={handleTamper}>
          Підмінити дані
        </button>
      </div>

      {error && <div className="notice notice-danger mt-4 mb-0">{error}</div>}

      {result && (
        <div className={`notice mt-4 mb-0 ${result.valid ? "notice-ok" : "notice-danger"}`}>
          <div className="font-semibold">{result.valid ? "Цілісність підтверджено" : "Виявлено підміну даних"}</div>
          <div className="mono text-[11.5px] mt-1.5 break-all space-y-0.5">
            <div>On-chain: {result.expected_hash}</div>
            <div>Обчислено: {result.computed_hash}</div>
          </div>
        </div>
      )}
    </section>
  );
}
