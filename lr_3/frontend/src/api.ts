import { AppConfig, DecisionRecord, FeatureVector } from "./types";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const errBody = await resp.json();
      if (errBody.detail) {
        detail = typeof errBody.detail === "string" ? errBody.detail : JSON.stringify(errBody.detail);
      }
    } catch {
      detail = resp.statusText || detail;
    }
    throw new Error(detail);
  }
  return (await resp.json()) as T;
}

export const api = {
  baseUrl: API_BASE,
  getConfig: () => requestJson<AppConfig>("/api/config"),
  registerProfile: (applicant: string, resourceId: string, features: FeatureVector) =>
    requestJson<{ saved: boolean }>("/api/requests/profile", {
      method: "POST",
      body: JSON.stringify({ applicant, resource_id: resourceId, features }),
    }),
  getDecisions: () => requestJson<{ decisions: DecisionRecord[] }>("/api/decisions"),
  getDecision: (requestId: number) =>
    requestJson<{
      request_id: number;
      offchain: DecisionRecord | null;
      evidence_raw: string | null;
    }>(`/api/decisions/${requestId}`),
  getEvidence: (hash: string) =>
    requestJson<{ hash: string; raw: string; parsed: Record<string, unknown> }>(`/api/evidence/${hash}`),
  verifyIntegrity: (payload: {
    request_id?: number;
    incident_id?: number;
    expected_hash?: string;
    raw_json?: string;
  }) =>
    requestJson<{
      valid: boolean;
      computed_hash: string;
      expected_hash: string;
      status_label: string;
    }>("/api/integrity/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  checkTelemetry: (payload: {
    user_address: string;
    hour: number;
    requests_per_hour: number;
    unique_resources: number;
    failed_ratio: number;
    is_new_device: number;
    trigger_onchain: boolean;
  }) =>
    requestJson<{
      is_anomaly: boolean;
      anomaly_score: number;
      anomaly_score_bps: number;
      reason_code: number;
      tx_hash: string | null;
      incident_id: number | null;
      input_data_hash: string;
      onchain_error: string | null;
    }>("/api/telemetry/check", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getTotpInfo: () =>
    requestJson<{ issuer: string; account: string; demo: boolean; provisioning_uri?: string; current_demo_code?: string }>(
      "/api/totp/info"
    ),
  verifyTotp: (payload: {
    code: string;
    incident_id: number;
    user_address: string;
    admin_address: string;
  }) =>
    requestJson<{
      verified: boolean;
      proof_hash: string;
      signature: string;
      signer: string;
      totp_timestamp: number;
    }>("/api/totp/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getMonitorStatus: () =>
    requestJson<{
      blockchain_connected: boolean;
      block_number: number | null;
      oracle_alive: boolean;
      oracle_state: Record<string, unknown>;
    }>("/api/monitor/status"),
  getMonitorEvents: () =>
    requestJson<{
      chain_events: Array<{
        contract: string;
        event: string;
        block_number: number;
        tx_hash: string;
        args: Record<string, unknown>;
      }>;
      oracle_logs: Array<Record<string, unknown>>;
    }>("/api/monitor/events"),
  getDrift: (simulate = false) =>
    requestJson<{
      source: string;
      live_sample_count: number;
      score_psi: number;
      max_psi: number;
      ks_statistic: number;
      ks_pvalue: number;
      status: string;
      alert: string;
      top_drifted_features: Array<{ feature: string; psi: number; status: string }>;
    }>(`/api/drift?simulate_drift=${simulate}`),
  getModels: () =>
    requestJson<{
      summary: {
        best_access_model?: string;
        models?: Array<{
          family: string;
          test_metrics: Record<string, number>;
          cv_5fold: Record<string, number>;
          train_time_sec: number;
          predict_latency_ms: number;
          model_size_kb: number;
        }>;
      };
    }>("/api/models"),
};
