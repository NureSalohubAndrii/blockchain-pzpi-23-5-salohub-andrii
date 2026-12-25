import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { keccak256, stringToBytes } from "viem";

// Вбудований модуль Node.js 22.13+. Прямий import не розпізнає Vitest 2
const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite");

const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(currentDir, "..", "..");
export const DEFAULT_DATA_DIR = path.join(ROOT_DIR, "offchain_data");

dotenv.config({ path: path.join(ROOT_DIR, ".env") });

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(payload: unknown): string {
  return JSON.stringify(sortKeys(payload), null, 2);
}

export function computeKeccak(rawText: string): `0x${string}` {
  return keccak256(stringToBytes(rawText));
}

function withDb<T>(baseDir: string, fn: (db: any) => T): T {
  fs.mkdirSync(baseDir, { recursive: true });
  const db = new DatabaseSync(path.join(baseDir, "offchain.db"));
  try {
    // Базу одночасно відкривають API та оракул
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("CREATE TABLE IF NOT EXISTS evidence (hash TEXT PRIMARY KEY, payload TEXT NOT NULL)");
    db.exec("CREATE TABLE IF NOT EXISTS records (kind TEXT, id TEXT, payload TEXT NOT NULL, PRIMARY KEY (kind, id))");
    return fn(db);
  } finally {
    db.close();
  }
}

function putRecord(kind: string, id: string, value: unknown, baseDir: string): void {
  withDb(baseDir, (db) =>
    db.prepare("INSERT OR REPLACE INTO records (kind, id, payload) VALUES (?, ?, ?)").run(kind, id, JSON.stringify(value))
  );
}

function listRecords(kind: string, baseDir: string): Record<string, any> {
  const rows = withDb(baseDir, (db) => db.prepare("SELECT id, payload FROM records WHERE kind = ?").all(kind)) as Array<{
    id: string;
    payload: string;
  }>;
  return Object.fromEntries(rows.map((row) => [row.id, JSON.parse(row.payload)]));
}

// Випадкова сіль не дає підібрати вміст запису за його хешем із блокчейну
export function saveEvidence(payload: Record<string, unknown>, baseDir: string = DEFAULT_DATA_DIR) {
  const raw = canonicalJson({ ...payload, salt: `0x${randomBytes(32).toString("hex")}` });
  const hash = computeKeccak(raw);
  withDb(baseDir, (db) => db.prepare("INSERT INTO evidence (hash, payload) VALUES (?, ?)").run(hash, raw));
  return { hash, raw };
}

export function loadEvidence(evidenceHash: string, baseDir: string = DEFAULT_DATA_DIR) {
  const trimmed = evidenceHash.trim().toLowerCase();
  const hash = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  const row = withDb(baseDir, (db) => db.prepare("SELECT payload FROM evidence WHERE hash = ?").get(hash)) as
    | { payload: string }
    | undefined;
  return row ? { hash, raw: row.payload, parsed: JSON.parse(row.payload) } : null;
}

export function verifyPayloadIntegrity(rawText: string, expectedHash: string) {
  const computed = computeKeccak(rawText);
  let expected = expectedHash.trim().toLowerCase();
  if (!expected.startsWith("0x")) {
    expected = `0x${expected}`;
  }
  return {
    valid: computed.toLowerCase() === expected,
    computed_hash: computed,
    expected_hash: expected,
  };
}

export function saveDecisionRecord(requestId: number, record: Record<string, any>, baseDir: string = DEFAULT_DATA_DIR) {
  putRecord("decision", String(requestId), record, baseDir);
}

export function loadDecisionsIndex(baseDir: string = DEFAULT_DATA_DIR): Record<string, any> {
  return listRecords("decision", baseDir);
}

export function saveIncidentRecord(incidentId: number, record: Record<string, any>, baseDir: string = DEFAULT_DATA_DIR) {
  putRecord("incident", String(incidentId), record, baseDir);
}

export function loadIncidentsIndex(baseDir: string = DEFAULT_DATA_DIR): Record<string, any> {
  return listRecords("incident", baseDir);
}

export function savePendingProfile(key: string, profile: Record<string, any>, baseDir: string = DEFAULT_DATA_DIR) {
  putRecord("profile", key.toLowerCase(), profile, baseDir);
}

export function getPendingProfile(key: string, baseDir: string = DEFAULT_DATA_DIR): Record<string, any> | null {
  return listRecords("profile", baseDir)[key.toLowerCase()] ?? null;
}

export function deletePendingProfile(key: string, baseDir: string = DEFAULT_DATA_DIR) {
  withDb(baseDir, (db) => db.prepare("DELETE FROM records WHERE kind = 'profile' AND id = ?").run(key.toLowerCase()));
}

// Після нового розгортання номери заявок починаються спочатку, тому старі картки рішень більше не чинні
export function clearDeploymentRecords(baseDir: string = DEFAULT_DATA_DIR) {
  withDb(baseDir, (db) => db.exec("DELETE FROM records WHERE kind IN ('decision', 'incident')"));
}
