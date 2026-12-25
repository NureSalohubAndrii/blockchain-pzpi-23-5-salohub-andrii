import * as fs from "fs";
import * as path from "path";
import { DatabaseSync } from "node:sqlite";
import { hexlify, keccak256, randomBytes, toUtf8Bytes } from "ethers";

const DEFAULT_DATA_DIR = path.resolve(__dirname, "data");

export interface StoredRecord {
  hash: string;
  filePath: string;
  raw: string;
}

export interface IntegrityResult {
  valid: boolean;
  computedHash: string;
  expectedHash: string;
}

function openDatabase(baseDir: string): DatabaseSync {
  fs.mkdirSync(baseDir, { recursive: true });
  const db = new DatabaseSync(path.join(baseDir, "offchain.db"));
  db.exec(
    "CREATE TABLE IF NOT EXISTS records (hash TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at TEXT NOT NULL)"
  );
  return db;
}

export function computeHash(raw: string): string {
  return keccak256(toUtf8Bytes(raw));
}

// Випадкова сіль не дає підібрати вміст запису за його хешем із блокчейну
export function saveRecord(payload: object, baseDir: string = DEFAULT_DATA_DIR): StoredRecord {
  const raw = JSON.stringify({ ...payload, salt: hexlify(randomBytes(32)) }, null, 2);
  const hash = computeHash(raw);
  const db = openDatabase(baseDir);
  try {
    db.prepare("INSERT INTO records (hash, payload, created_at) VALUES (?, ?, ?)").run(
      hash,
      raw,
      new Date().toISOString()
    );
  } finally {
    db.close();
  }
  return { hash, filePath: exportRecord(hash, baseDir), raw };
}

// Вивантажує запис із бази у файл, який можна передати на перевірку
export function exportRecord(hash: string, baseDir: string = DEFAULT_DATA_DIR): string {
  const db = openDatabase(baseDir);
  try {
    const row = db.prepare("SELECT payload FROM records WHERE hash = ?").get(hash) as
      | { payload: string }
      | undefined;
    if (!row) throw new Error(`Record not found: ${hash}`);
    const filePath = path.join(baseDir, `${hash}.json`);
    fs.writeFileSync(filePath, row.payload, "utf8");
    return filePath;
  } finally {
    db.close();
  }
}

export function loadRecord(filePath: string): string {
  return fs.readFileSync(filePath, "utf8");
}

export function verifyIntegrity(filePath: string, expectedOnChainHash: string): IntegrityResult {
  const raw = loadRecord(filePath);
  const computedHash = computeHash(raw);
  return {
    valid: computedHash.toLowerCase() === expectedOnChainHash.toLowerCase(),
    computedHash,
    expectedHash: expectedOnChainHash,
  };
}
