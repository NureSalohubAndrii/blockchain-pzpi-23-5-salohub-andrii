import * as fs from "fs";
import * as path from "path";
import { keccak256, toUtf8Bytes } from "ethers";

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

export function computeHash(raw: string): string {
  return keccak256(toUtf8Bytes(raw));
}

export function saveRecord(payload: unknown, baseDir: string = DEFAULT_DATA_DIR): StoredRecord {
  fs.mkdirSync(baseDir, { recursive: true });
  const raw = JSON.stringify(payload, null, 2);
  const hash = computeHash(raw);
  const filePath = path.join(baseDir, `${hash}.json`);
  fs.writeFileSync(filePath, raw, "utf8");
  return { hash, filePath, raw };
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
