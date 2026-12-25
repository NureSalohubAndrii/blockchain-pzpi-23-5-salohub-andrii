export interface FeatureVector {
  RESOURCE: number;
  MGR_ID: number;
  ROLE_ROLLUP_1: number;
  ROLE_ROLLUP_2: number;
  ROLE_DEPTNAME: number;
  ROLE_TITLE: number;
  ROLE_FAMILY_DESC: number;
  ROLE_FAMILY: number;
  ROLE_CODE: number;
}

export interface ResourceItem {
  key: string;
  name: string;
  department: string;
  sensitivity: string;
  description: string;
  resource_id: string;
  default_features: FeatureVector;
}

export interface RiskPreset {
  label: string;
  overrides: Partial<FeatureVector>;
}

export interface DeploymentConfig {
  network: string;
  chainId: number;
  accounts: {
    admin: string;
    oracle: string;
    totpSigner: string;
    resourceOwner: string;
    employee: string;
  };
  contracts: {
    accessControlManager: string;
    accessRequestManager: string;
    auditAndRestrictionOracle: string;
  };
  models: {
    accessModelVersion: string;
    accessModelTxHash: string;
    anomalyModelVersion: string;
    anomalyModelTxHash: string;
  };
}

export interface AppConfig {
  blockchain_connected: boolean;
  rpc_url: string;
  deployment: DeploymentConfig | null;
  resources: ResourceItem[];
  risk_presets: Record<string, RiskPreset>;
}

export interface FactorItem {
  feature: string;
  label: string;
  value: string;
  impact: number;
  direction: "APPROVE" | "REJECT";
}

export interface OnChainRequest {
  requestId: number;
  applicant: string;
  durationSeconds: number;
  status: string;
  recommendation: string;
  confidenceScore: number;
  createdAt: number;
  deadline: number;
  resourceId: string;
  modelVersion: string;
  inputDataHash: string;
  reasonHash: string;
}

export interface OnChainIncident {
  incidentId: number;
  user: string;
  timestamp: number;
  anomalyScore: number;
  reasonCode: number;
  resolved: boolean;
  modelVersion: string;
  inputDataHash: string;
}

export interface RegisteredModelItem {
  contract: string;
  modelVersion: string;
  modelType: string;
  registeredAt: number;
  active: boolean;
}

export interface DecisionRecord {
  request_id: number;
  verdict: string;
  confidence_bps: number;
  confidence_pct: number;
  approve_probability: number;
  model_family: string;
  model_version: string;
  input_data_hash: string;
  tx_hash: string;
  top_factors: FactorItem[];
  features: FeatureVector;
}

export interface TxBannerState {
  status: "idle" | "pending" | "success" | "error";
  message: string;
  txHash?: string;
}
