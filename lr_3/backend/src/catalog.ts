import { keccak256, stringToBytes } from "viem";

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

export interface ResourceCatalogItem {
  key: string;
  name: string;
  department: string;
  sensitivity: string;
  description: string;
  default_features: FeatureVector;
  resource_id?: string;
}

export const RESOURCE_CATALOG: ResourceCatalogItem[] = [
  {
    key: "PROD_DB_ANALYTICS",
    name: "Production Analytics DB",
    department: "Data & Analytics",
    sensitivity: "HIGH",
    description: "Аналітичне сховище транзакційних даних із доступом за TTL",
    default_features: {
      RESOURCE: 39353,
      MGR_ID: 85475,
      ROLE_ROLLUP_1: 117961,
      ROLE_ROLLUP_2: 118300,
      ROLE_DEPTNAME: 123472,
      ROLE_TITLE: 117905,
      ROLE_FAMILY_DESC: 117906,
      ROLE_FAMILY: 290919,
      ROLE_CODE: 117908,
    },
  },
  {
    key: "FINANCE_LEDGER_API",
    name: "Finance Ledger API",
    department: "Finance",
    sensitivity: "CRITICAL",
    description: "API фінансового обліку та звітності",
    default_features: {
      RESOURCE: 17183,
      MGR_ID: 1540,
      ROLE_ROLLUP_1: 117961,
      ROLE_ROLLUP_2: 118343,
      ROLE_DEPTNAME: 123125,
      ROLE_TITLE: 118536,
      ROLE_FAMILY_DESC: 118536,
      ROLE_FAMILY: 308574,
      ROLE_CODE: 118539,
    },
  },
  {
    key: "HR_PAYROLL_VAULT",
    name: "HR Payroll Vault",
    department: "Human Resources",
    sensitivity: "CRITICAL",
    description: "Сховище нарахувань та кадрових документів",
    default_features: {
      RESOURCE: 36724,
      MGR_ID: 14457,
      ROLE_ROLLUP_1: 118219,
      ROLE_ROLLUP_2: 118220,
      ROLE_DEPTNAME: 117884,
      ROLE_TITLE: 117879,
      ROLE_FAMILY_DESC: 267952,
      ROLE_FAMILY: 19721,
      ROLE_CODE: 117880,
    },
  },
  {
    key: "ML_FEATURE_STORE",
    name: "ML Feature Store",
    department: "AI Engineering",
    sensitivity: "MEDIUM",
    description: "Корпоративне сховище ознак для моделей машинного навчання",
    default_features: {
      RESOURCE: 36135,
      MGR_ID: 5396,
      ROLE_ROLLUP_1: 117961,
      ROLE_ROLLUP_2: 118343,
      ROLE_DEPTNAME: 119993,
      ROLE_TITLE: 118321,
      ROLE_FAMILY_DESC: 240983,
      ROLE_FAMILY: 290919,
      ROLE_CODE: 118322,
    },
  },
];

export const RISK_PRESETS = {
  standard: {
    label: "Стандартний профіль працівника (низький ризик)",
    overrides: {},
  },
  high_risk: {
    label: "Підозрілий запит (нетиповий ресурс/менеджер — високий ризик)",
    overrides: {
      RESOURCE: 42085,
      MGR_ID: 13794,
      ROLE_ROLLUP_1: 117961,
      ROLE_ROLLUP_2: 118052,
      ROLE_DEPTNAME: 120417,
      ROLE_TITLE: 118702,
      ROLE_FAMILY_DESC: 125047,
      ROLE_FAMILY: 118704,
      ROLE_CODE: 118705,
    },
  },
  cold_start: {
    label: "Новий невідомий ресурс (Cold Start)",
    overrides: {
      RESOURCE: 999999,
      MGR_ID: 888888,
      ROLE_TITLE: 777777,
    },
  },
};

export function resourceKeyToId(key: string): `0x${string}` {
  return keccak256(stringToBytes(key));
}

export function getCatalogWithIds(): Array<ResourceCatalogItem & { resource_id: `0x${string}` }> {
  return RESOURCE_CATALOG.map((item) => ({
    ...item,
    resource_id: resourceKeyToId(item.key),
  }));
}

export function findResourceById(resourceId: string) {
  const target = resourceId.toLowerCase();
  return getCatalogWithIds().find((item) => item.resource_id.toLowerCase() === target) ?? null;
}
