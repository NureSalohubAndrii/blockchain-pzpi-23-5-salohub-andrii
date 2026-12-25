import fs from "node:fs";
import path from "node:path";
import * as ort from "onnxruntime-node";
import type { FeatureVector } from "./catalog.js";
import { ROOT_DIR } from "./storage.js";

const ARTIFACTS_DIR = path.join(ROOT_DIR, "ml", "artifacts");

const FEATURE_LABELS: Record<string, string> = {
  RESOURCE: "Ресурс (історія схвалень)",
  MGR_ID: "Менеджер / команда",
  ROLE_ROLLUP_1: "Ієрархія ролі (рівень 1)",
  ROLE_ROLLUP_2: "Ієрархія ролі (рівень 2)",
  ROLE_DEPTNAME: "Департамент",
  ROLE_TITLE: "Посада працівника",
  ROLE_FAMILY_DESC: "Опис сімейства ролі",
  ROLE_FAMILY: "Сімейство ролі",
  ROLE_CODE: "Код ролі",
  RESOURCE__ROLE_TITLE: "Зв'язка Ресурс + Посада",
  ROLE_DEPTNAME__ROLE_TITLE: "Зв'язка Департамент + Посада",
  MGR_ID__RESOURCE: "Зв'язка Менеджер + Ресурс",
};

interface AccessEncoderMeta {
  model_family: string;
  threshold: number;
  global_mean: number;
  all_cols: string[];
  feature_names: string[];
  train_means: number[];
  te_maps: Record<string, Record<string, number>>;
  freq_maps: Record<string, Record<string, number>>;
  reference_scores: number[];
  reference_matrix_sample: number[][];
}

interface AnomalyMeta {
  features: string[];
  score_min: number;
  score_max: number;
  feature_means: Record<string, number>;
  metrics: Record<string, any>;
}

export interface SessionTelemetry {
  hour: number;
  requests_per_hour: number;
  unique_resources: number;
  failed_ratio: number;
  is_new_device: number;
}

export class OnnxInferenceEngine {
  private accessSession: ort.InferenceSession | null = null;
  private anomalySession: ort.InferenceSession | null = null;
  private accessMeta: AccessEncoderMeta | null = null;
  private anomalyMeta: AnomalyMeta | null = null;
  private modelHashes: Record<string, any> | null = null;

  constructor(private readonly artifactsDir: string = ARTIFACTS_DIR) {}

  async init(): Promise<void> {
    if (!this.accessSession) {
      const modelPath = path.join(this.artifactsDir, "access_model.onnx");
      const metaPath = path.join(this.artifactsDir, "access_encoder.json");
      this.accessSession = await ort.InferenceSession.create(modelPath, {
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
      });
      this.accessMeta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
    }
    if (!this.anomalySession) {
      const anmPath = path.join(this.artifactsDir, "anomaly_model.onnx");
      const anmMetaPath = path.join(this.artifactsDir, "anomaly_meta.json");
      this.anomalySession = await ort.InferenceSession.create(anmPath, {
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
      });
      this.anomalyMeta = JSON.parse(fs.readFileSync(anmMetaPath, "utf-8"));
    }
    if (!this.modelHashes) {
      const hashPath = path.join(this.artifactsDir, "model_hashes.json");
      this.modelHashes = fs.existsSync(hashPath) ? JSON.parse(fs.readFileSync(hashPath, "utf-8")) : {};
    }
  }

  getModelHashes(): Record<string, any> {
    if (!this.modelHashes) {
      const hashPath = path.join(this.artifactsDir, "model_hashes.json");
      this.modelHashes = fs.existsSync(hashPath) ? JSON.parse(fs.readFileSync(hashPath, "utf-8")) : {};
    }
    return this.modelHashes!;
  }

  getAccessMeta(): AccessEncoderMeta {
    if (!this.accessMeta) {
      throw new Error("ONNX engine not initialized");
    }
    return this.accessMeta;
  }

  encodeAccessFeatures(raw: FeatureVector): Float32Array {
    const meta = this.getAccessMeta();
    const extended: Record<string, string> = {
      RESOURCE: String(Math.trunc(raw.RESOURCE)),
      MGR_ID: String(Math.trunc(raw.MGR_ID)),
      ROLE_ROLLUP_1: String(Math.trunc(raw.ROLE_ROLLUP_1)),
      ROLE_ROLLUP_2: String(Math.trunc(raw.ROLE_ROLLUP_2)),
      ROLE_DEPTNAME: String(Math.trunc(raw.ROLE_DEPTNAME)),
      ROLE_TITLE: String(Math.trunc(raw.ROLE_TITLE)),
      ROLE_FAMILY_DESC: String(Math.trunc(raw.ROLE_FAMILY_DESC)),
      ROLE_FAMILY: String(Math.trunc(raw.ROLE_FAMILY)),
      ROLE_CODE: String(Math.trunc(raw.ROLE_CODE)),
      RESOURCE__ROLE_TITLE: `${Math.trunc(raw.RESOURCE)}_${Math.trunc(raw.ROLE_TITLE)}`,
      ROLE_DEPTNAME__ROLE_TITLE: `${Math.trunc(raw.ROLE_DEPTNAME)}_${Math.trunc(raw.ROLE_TITLE)}`,
      MGR_ID__RESOURCE: `${Math.trunc(raw.MGR_ID)}_${Math.trunc(raw.RESOURCE)}`,
    };

    const vec = new Float32Array(meta.all_cols.length * 2);
    let offset = 0;
    for (const col of meta.all_cols) {
      const key = extended[col];
      const te = meta.te_maps[col]?.[key] ?? meta.global_mean;
      const freq = meta.freq_maps[col]?.[key] ?? 0.0;
      vec[offset++] = te;
      vec[offset++] = freq;
    }
    return vec;
  }

  async predictBatchProba(rows: Float32Array[], dim: number): Promise<number[]> {
    await this.init();
    const flat = new Float32Array(rows.length * dim);
    for (let i = 0; i < rows.length; i++) {
      flat.set(rows[i], i * dim);
    }
    const tensor = new ort.Tensor("float32", flat, [rows.length, dim]);
    const outputs = await this.accessSession!.run({ float_input: tensor });
    const probTensor = outputs[this.accessSession!.outputNames[1]];
    const data = probTensor.data as Float32Array;
    const probs: number[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      probs[i] = Number(data[i * 2 + 1]);
    }
    return probs;
  }

  async predictAccessOnly(raw: FeatureVector): Promise<{ prob: number; verdict: string; confidence_bps: number }> {
    await this.init();
    const meta = this.getAccessMeta();
    const xVec = this.encodeAccessFeatures(raw);
    const [prob] = await this.predictBatchProba([xVec], xVec.length);
    const verdict = prob >= meta.threshold ? "APPROVE" : "REJECT";
    const conf = verdict === "APPROVE" ? prob : 1.0 - prob;
    return {
      prob,
      verdict,
      confidence_bps: Math.round(Math.max(0, Math.min(1, conf)) * 10000),
    };
  }

  async explainAccessPrediction(raw: FeatureVector, topK: number = 6) {
    await this.init();
    const meta = this.getAccessMeta();
    const xVec = this.encodeAccessFeatures(raw);
    const baseVec = Float32Array.from(meta.train_means);
    const dim = xVec.length;

    const groups = meta.all_cols;
    const batch: Float32Array[] = [xVec, baseVec];
    for (let g = 0; g < groups.length; g++) {
      const i0 = g * 2;
      const i1 = g * 2 + 1;
      const withoutGroup = new Float32Array(xVec);
      withoutGroup[i0] = baseVec[i0];
      withoutGroup[i1] = baseVec[i1];
      batch.push(withoutGroup);

      const onlyGroup = new Float32Array(baseVec);
      onlyGroup[i0] = xVec[i0];
      onlyGroup[i1] = xVec[i1];
      batch.push(onlyGroup);
    }

    const probs = await this.predictBatchProba(batch, dim);
    const prob = probs[0];
    const baseProb = probs[1];

    const factors = groups.map((groupName, g) => {
      const probWithout = probs[2 + g * 2];
      const probOnly = probs[2 + g * 2 + 1];
      const impact = 0.5 * ((prob - probWithout) + (probOnly - baseProb));
      let rawVal: string;
      if (groupName.includes("__")) {
        const [a, b] = groupName.split("__") as [keyof FeatureVector, keyof FeatureVector];
        rawVal = `${raw[a]} / ${raw[b]}`;
      } else {
        rawVal = String(raw[groupName as keyof FeatureVector]);
      }
      return {
        feature: groupName,
        label: FEATURE_LABELS[groupName] || groupName,
        value: rawVal,
        impact: Number(impact.toFixed(4)),
        direction: impact >= 0 ? "APPROVE" : "REJECT",
      };
    });

    factors.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));

    const verdict = prob >= meta.threshold ? "APPROVE" : "REJECT";
    const confidence = verdict === "APPROVE" ? prob : 1.0 - prob;
    const confidenceBps = Math.round(Math.max(0, Math.min(1, confidence)) * 10000);

    return {
      model_family: meta.model_family,
      model_version: this.getModelHashes().access_model?.keccak256 ?? null,
      verdict,
      approve_probability: Number(prob.toFixed(4)),
      reject_probability: Number((1.0 - prob).toFixed(4)),
      base_probability: Number(baseProb.toFixed(4)),
      confidence: Number(confidence.toFixed(4)),
      confidence_bps: confidenceBps,
      threshold: meta.threshold,
      top_factors: factors.slice(0, topK),
    };
  }

  async predictSessionAnomaly(session: SessionTelemetry) {
    await this.init();
    const meta = this.anomalyMeta!;
    const vec = new Float32Array([
      session.hour,
      session.requests_per_hour,
      session.unique_resources,
      session.failed_ratio,
      session.is_new_device,
    ]);
    const tensor = new ort.Tensor("float32", vec, [1, 5]);
    const outputs = await this.anomalySession!.run({ float_input: tensor });
    const labelVal = Number((outputs[this.anomalySession!.outputNames[0]].data as BigInt64Array)[0]);
    const decisionVal = Number((outputs[this.anomalySession!.outputNames[1]].data as Float32Array)[0]);
    const rawNeg = -decisionVal;
    const isAnomaly = labelVal === -1;

    const span = Math.max(meta.score_max - meta.score_min, 1e-6);
    const norm = Math.max(0, Math.min(1, (rawNeg - meta.score_min) / span));
    const anomalyBps = Math.round(norm * 10000);

    let reasonCode = 1;
    if (session.failed_ratio >= 0.4) {
      reasonCode = 3;
    } else if (session.unique_resources >= 15) {
      reasonCode = 2;
    } else if (session.hour < 6 || session.hour >= 23) {
      reasonCode = 1;
    }

    const factors = meta.features.map((f) => {
      const val = Number(session[f as keyof SessionTelemetry]);
      const meanVal = Number(meta.feature_means[f] ?? 0);
      return {
        feature: f,
        value: val,
        baseline_mean: Number(meanVal.toFixed(2)),
        deviation: Number((val - meanVal).toFixed(2)),
      };
    });

    return {
      is_anomaly: isAnomaly,
      anomaly_score: Number(norm.toFixed(4)),
      anomaly_score_bps: anomalyBps,
      reason_code: reasonCode,
      factors,
    };
  }
}

export function computePsi(reference: number[], current: number[], bins: number = 10): number {
  const sortedRef = [...reference].sort((a, b) => a - b);
  const edges: number[] = [];
  for (let i = 0; i <= bins; i++) {
    const idx = Math.min(sortedRef.length - 1, Math.floor((i / bins) * (sortedRef.length - 1)));
    const val = sortedRef[idx];
    if (edges.length === 0 || val > edges[edges.length - 1]) {
      edges.push(val);
    }
  }
  if (edges.length < 3) {
    return 0.0;
  }
  edges[0] = -Infinity;
  edges[edges.length - 1] = Infinity;

  const numBins = edges.length - 1;
  const refCounts = new Array<number>(numBins).fill(0);
  const curCounts = new Array<number>(numBins).fill(0);

  const countInto = (arr: number[], target: number[]) => {
    for (const v of arr) {
      for (let b = 0; b < numBins; b++) {
        if (v >= edges[b] && v < edges[b + 1]) {
          target[b]++;
          break;
        }
      }
    }
  };
  countInto(reference, refCounts);
  countInto(current, curCounts);

  const eps = 1e-4;
  let psi = 0.0;
  for (let b = 0; b < numBins; b++) {
    const q = Math.max(refCounts[b] / Math.max(reference.length, 1), eps);
    const p = Math.max(curCounts[b] / Math.max(current.length, 1), eps);
    psi += (p - q) * Math.log(p / q);
  }
  return Number(psi.toFixed(4));
}

export function computeKsStatistic(a: number[], b: number[]): number {
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  let ia = 0;
  let ib = 0;
  let maxD = 0;
  while (ia < sa.length && ib < sb.length) {
    const x = Math.min(sa[ia], sb[ib]);
    while (ia < sa.length && sa[ia] <= x) ia++;
    while (ib < sb.length && sb[ib] <= x) ib++;
    const d = Math.abs(ia / sa.length - ib / sb.length);
    if (d > maxD) maxD = d;
  }
  return Number(maxD.toFixed(4));
}

// Асимптотичне p-значення двовибіркового тесту Колмогорова – Смирнова
export function computeKsPvalue(d: number, n: number, m: number): number {
  const en = Math.sqrt((n * m) / (n + m));
  const lambda = (en + 0.12 + 0.11 / en) * d;
  if (lambda < 0.2) {
    return 1.0;
  }
  let sum = 0;
  for (let j = 1; j <= 100; j++) {
    sum += 2 * (j % 2 === 1 ? 1 : -1) * Math.exp(-2 * j * j * lambda * lambda);
  }
  return Number(Math.max(0, Math.min(1, sum)).toFixed(6));
}

export function evaluateDrift(
  refScores: number[],
  curScores: number[],
  refMatrix: number[][],
  curMatrix: number[][],
  featureNames: string[]
) {
  const scorePsi = computePsi(refScores, curScores, 10);
  const ksStat = computeKsStatistic(refScores, curScores);

  const featureDrifts = featureNames.map((name, idx) => {
    const refCol = refMatrix.map((row) => row[idx]);
    const curCol = curMatrix.map((row) => row[idx]);
    const psiVal = computePsi(refCol, curCol, 8);
    const status = psiVal >= 0.25 ? "CRITICAL" : psiVal >= 0.1 ? "WARNING" : "OK";
    return { feature: name, psi: psiVal, status };
  });

  featureDrifts.sort((a, b) => b.psi - a.psi);
  const maxPsi = Math.max(scorePsi, featureDrifts[0]?.psi ?? 0);

  let status = "OK";
  let alert = "Розподіл даних стабільний (дрейфу не виявлено).";
  if (maxPsi >= 0.25) {
    status = "CRITICAL";
    alert = "Виявлено критичний дрейф даних (PSI >= 0.25): рекомендовано перенавчання моделі.";
  } else if (maxPsi >= 0.1) {
    status = "WARNING";
    alert = "Виявлено помірний зсув ознак (0.10 <= PSI < 0.25): потрібен моніторинг.";
  }

  return {
    score_psi: scorePsi,
    max_psi: Number(maxPsi.toFixed(4)),
    ks_statistic: ksStat,
    ks_pvalue: computeKsPvalue(ksStat, refScores.length, curScores.length),
    status,
    alert,
    top_drifted_features: featureDrifts.slice(0, 8),
  };
}
