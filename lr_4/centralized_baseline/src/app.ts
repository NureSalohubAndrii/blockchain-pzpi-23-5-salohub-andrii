import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { z } from "zod";

const createReqSchema = z.object({
  applicant: z.string().min(1),
  resource_id: z.string().min(1),
  duration_seconds: z.number().int().min(60).max(2592000),
});

const recSchema = z.object({
  verdict: z.string().min(1),
  confidence_bps: z.number().int().min(0).max(10000),
  model_version: z.string().min(1),
});

const approveSchema = z.object({
  approver: z.string().min(1),
});

export function initCentralizedDb(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      applicant TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      status TEXT NOT NULL,
      recommendation TEXT,
      confidence_bps INTEGER,
      model_version TEXT,
      created_at REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS permissions (
      applicant TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      expiration_ts REAL NOT NULL,
      is_active INTEGER NOT NULL,
      PRIMARY KEY (applicant, resource_id)
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      request_id INTEGER,
      actor TEXT NOT NULL,
      details TEXT,
      created_at REAL NOT NULL
    );
  `);
  return db;
}

export function createCentralizedApp(dbPath: string) {
  const db = initCentralizedDb(dbPath);
  const app = express();
  app.use(express.json());

  app.post("/requests", (req, res) => {
    const parsed = createReqSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const now = Date.now() / 1000;
    const info = db
      .prepare(
        "INSERT INTO requests (applicant, resource_id, duration_seconds, status, created_at) VALUES (?, ?, ?, 'PENDING', ?)"
      )
      .run(parsed.data.applicant, parsed.data.resource_id, parsed.data.duration_seconds, now);
    const reqId = Number(info.lastInsertRowid);
    db.prepare(
      "INSERT INTO audit_logs (action, request_id, actor, details, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run("SUBMIT", reqId, parsed.data.applicant, parsed.data.resource_id, now);
    return res.json({ request_id: reqId, status: "PENDING" });
  });

  app.post("/requests/:id/recommend", (req, res) => {
    const reqId = Number(req.params.id);
    const parsed = recSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const row = db.prepare("SELECT status FROM requests WHERE id = ?").get(reqId) as any;
    if (!row) {
      return res.status(404).json({ detail: "Request not found" });
    }
    if (row.status !== "PENDING") {
      return res.status(409).json({ detail: "Invalid state transition" });
    }
    const now = Date.now() / 1000;
    db.prepare(
      "UPDATE requests SET status = 'RECOMMENDED', recommendation = ?, confidence_bps = ?, model_version = ? WHERE id = ?"
    ).run(parsed.data.verdict, parsed.data.confidence_bps, parsed.data.model_version, reqId);
    db.prepare(
      "INSERT INTO audit_logs (action, request_id, actor, details, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run("RECOMMEND", reqId, "oracle", `${parsed.data.verdict}:${parsed.data.confidence_bps}`, now);
    return res.json({ request_id: reqId, status: "RECOMMENDED", verdict: parsed.data.verdict });
  });

  app.post("/requests/:id/approve", (req, res) => {
    const reqId = Number(req.params.id);
    const parsed = approveSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(422).json({ detail: parsed.error.issues });
    }
    const row = db.prepare("SELECT * FROM requests WHERE id = ?").get(reqId) as any;
    if (!row) {
      return res.status(404).json({ detail: "Request not found" });
    }
    if (row.status !== "RECOMMENDED") {
      return res.status(409).json({ detail: "Request must be RECOMMENDED" });
    }
    const now = Date.now() / 1000;
    const exp = now + Number(row.duration_seconds);
    db.prepare("UPDATE requests SET status = 'APPROVED' WHERE id = ?").run(reqId);
    db.prepare(
      `INSERT INTO permissions (applicant, resource_id, expiration_ts, is_active) VALUES (?, ?, ?, 1)
       ON CONFLICT(applicant, resource_id) DO UPDATE SET expiration_ts = excluded.expiration_ts, is_active = 1`
    ).run(row.applicant, row.resource_id, exp);
    db.prepare(
      "INSERT INTO audit_logs (action, request_id, actor, details, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run("APPROVE", reqId, parsed.data.approver, `exp=${Math.floor(exp)}`, now);
    return res.json({ request_id: reqId, status: "APPROVED", expiration_ts: exp });
  });

  app.get("/access/check", (req, res) => {
    const applicant = String(req.query.applicant || "");
    const resourceId = String(req.query.resource_id || "");
    const now = Date.now() / 1000;
    const row = db
      .prepare("SELECT expiration_ts, is_active FROM permissions WHERE applicant = ? AND resource_id = ?")
      .get(applicant, resourceId) as any;
    const allowed = Boolean(row && Number(row.is_active) === 1 && now < Number(row.expiration_ts));
    return res.json({ allowed });
  });

  app.get("/audit", (_req, res) => {
    const requests = db.prepare("SELECT * FROM requests ORDER BY id ASC").all();
    const auditLogs = db.prepare("SELECT * FROM audit_logs ORDER BY id ASC").all();
    return res.json({ requests, audit_logs: auditLogs });
  });

  return { app, db };
}
