import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../../lr_3/backend/src/app.js";
import { RESOURCE_CATALOG, RISK_PRESETS } from "../../lr_3/backend/src/catalog.js";
import { BlockchainClient } from "../../lr_3/backend/src/chain.js";
import { signTotpProof } from "../../lr_3/backend/src/totpService.js";
import { OracleService } from "../../lr_3/oracle/src/index.js";
import {
  ACCOUNTS,
  deploySystem,
  ensureDirs,
  fundUsers,
  HARDHAT_KEYS,
  keccakId,
  makeClients,
  revertReason,
  saveJson,
  testUser,
  withHardhatNode,
  writeAndWait,
} from "./common.js";

type Outcome = "відбито" | "частково" | "вдалася";

interface Attack {
  id: string;
  name: string;
  target: string;
  outcome: Outcome;
  checks: Array<{ step: string; expected: string; actual: string }>;
}

const NODE_PORT = 8551;
const PROXY_PORT = 8552;
const RESOURCE = keccakId("PROD_DB_ANALYTICS");
const EVIDENCE = keccakId("evidence");

// Проксі між сервісами і вузлом дає змогу «вимкнути» мережу, не втрачаючи стан ланцюга
function createProxy() {
  const sockets = new Set<net.Socket>();
  let server: net.Server | null = null;
  return {
    start: () =>
      new Promise<void>((resolve) => {
        server = net.createServer((client) => {
          const upstream = net.connect(NODE_PORT, "127.0.0.1");
          for (const s of [client, upstream]) {
            sockets.add(s);
            s.on("error", () => s.destroy());
            s.on("close", () => sockets.delete(s));
          }
          client.pipe(upstream).pipe(client);
        });
        server.listen(PROXY_PORT, "127.0.0.1", () => resolve());
      }),
    stop: () =>
      new Promise<void>((resolve) => {
        server!.close(() => resolve());
        for (const s of sockets) s.destroy();
      }),
  };
}

export async function runExperiment() {
  ensureDirs();
  process.env.ORACLE_PRIVATE_KEY = HARDHAT_KEYS.oracle;
  const attacks: Attack[] = [];
  const faults: Array<{ id: string; name: string; passed: boolean; observed: Record<string, unknown> }> = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lr4-exp5-"));
  const deployment = path.join(dir, "deployment.json");
  const data = path.join(dir, "data");
  const state = path.join(dir, "state");
  const direct = `http://127.0.0.1:${NODE_PORT}`;
  const viaProxy = `http://127.0.0.1:${PROXY_PORT}`;
  const proxy = createProxy();

  const blocked = (id: string, name: string, target: string, checks: Attack["checks"]) =>
    attacks.push({ id, name, target, checks, outcome: checks.every((c) => c.expected === c.actual) ? "відбито" : "вдалася" });

  try {
    await withHardhatNode(NODE_PORT, async () => {
      await proxy.start();
      const { publicClient } = makeClients(direct);
      const ctx = await deploySystem(direct, deployment);
      await fundUsers(direct, 20);
      const { arm, acm, audit } = ctx;
      const submit = (user: any) =>
        writeAndWait(direct, user, arm.address, arm.abi, "submitRequest", [RESOURCE, 86400n]);
      const now = async () => Number((await publicClient.getBlock({ blockTag: "latest" })).timestamp);
      const proof = async (incidentId: number, user: string, ts: number, key: string) =>
        (
          await signTotpProof({
            chainId: ctx.chainId,
            oracleContractAddress: audit.address,
            incidentId,
            userAddress: user,
            adminAddress: ACCOUNTS.admin.address,
            totpTimestamp: ts,
            privateKey: key,
          })
        ).signature;

      const client = new BlockchainClient(viaProxy, deployment);
      const oracle = new OracleService({ client, stateDir: state, offchainDir: data, retryDelayMs: 50 });
      const server = http.createServer(createApp({ chainClient: client, dataDir: data, oracleStateDir: state }));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
      const call = async (method: string, route: string, body?: unknown) => {
        const res = await fetch(url + route, {
          method,
          headers: { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let json: any = null;
        try {
          json = JSON.parse(text);
        } catch {
          // тіло не у форматі JSON
        }
        return { status: res.status, json };
      };

      try {
        // ---------- Атаки на контракти ----------
        const [alice, bob, carol, dave, erin, frank] = [0, 1, 2, 3, 4, 5].map(testUser);
        await submit(alice);
        const noRole = "AccessControlUnauthorizedAccount";
        blocked("A1", "Виклик функцій без ролі", "Контракти", [
          {
            step: "стороння адреса викликає attachRecommendation",
            expected: noRole,
            actual: await revertReason(direct, "attacker", arm.address, arm.abi, "attachRecommendation", [1n, 1, 9000, ctx.accessHash, EVIDENCE]),
          },
          {
            step: "працівник викликає restrictUser",
            expected: noRole,
            actual: await revertReason(direct, alice, audit.address, audit.abi, "restrictUser", [bob.address, 1, 9000, ctx.anomalyHash, EVIDENCE]),
          },
          {
            step: "оракул викликає grantAccess",
            expected: noRole,
            actual: await revertReason(direct, "oracle", acm.address, acm.abi, "grantAccess", [alice.address, RESOURCE, 86400n]),
          },
        ]);

        blocked("A2", "Незареєстрована модель", "Контракти", [
          {
            step: "рекомендація з хешем невідомої моделі",
            expected: "ModelVersionNotRegistered",
            actual: await revertReason(direct, "oracle", arm.address, arm.abi, "attachRecommendation", [1n, 1, 9900, keccakId("poisoned"), EVIDENCE]),
          },
        ]);

        await writeAndWait(direct, "oracle", arm.address, arm.abi, "attachRecommendation", [1n, 2, 8400, ctx.accessHash, EVIDENCE]);
        blocked("A3", "Повторна відправка результату", "Контракти", [
          {
            step: "друга рекомендація APPROVE після REJECT",
            expected: "InvalidStateTransition",
            actual: await revertReason(direct, "oracle", arm.address, arm.abi, "attachRecommendation", [1n, 1, 9900, ctx.accessHash, EVIDENCE]),
          },
        ]);

        const notOwner = await revertReason(direct, alice, arm.address, arm.abi, "approveRequest", [1n]);
        await writeAndWait(direct, "oracle", audit.address, audit.abi, "restrictUser", [alice.address, 1, 9200, ctx.anomalyHash, EVIDENCE]);
        blocked("A4", "Схвалення в обхід правил", "Контракти", [
          { step: "заявник схвалює власну заявку", expected: "NotResourceOwner", actual: notOwner },
          {
            step: "власник схвалює заявку обмеженого користувача",
            expected: "ApplicantIsRestricted",
            actual: await revertReason(direct, "resource_owner", arm.address, arm.abi, "approveRequest", [1n]),
          },
        ]);

        const ts = await now();
        const unrestrict = (incident: number, stamp: number, signature: string) =>
          [BigInt(incident), alice.address, BigInt(stamp), signature] as unknown[];
        const forged = await revertReason(direct, "admin", audit.address, audit.abi, "unrestrictWithTOTP",
          unrestrict(1, ts, await proof(1, alice.address, ts, HARDHAT_KEYS.attacker)));
        const expired = await revertReason(direct, "admin", audit.address, audit.abi, "unrestrictWithTOTP",
          unrestrict(1, ts - 180, await proof(1, alice.address, ts - 180, HARDHAT_KEYS.totp_signer)));
        const valid = await proof(1, alice.address, ts, HARDHAT_KEYS.totp_signer);
        await writeAndWait(direct, "admin", audit.address, audit.abi, "unrestrictWithTOTP", unrestrict(1, ts, valid));
        await writeAndWait(direct, "oracle", audit.address, audit.abi, "restrictUser", [alice.address, 1, 9300, ctx.anomalyHash, EVIDENCE]);
        const ts2 = await now();
        blocked("A5", "Обхід другого фактора", "Контракти, 2FA", [
          { step: "підпис чужим ключем", expected: "InvalidTOTPProof", actual: forged },
          { step: "підпис, якому 180 секунд", expected: "TOTPWindowExpired", actual: expired },
          {
            step: "старий підпис для того самого інциденту",
            expected: "IncidentAlreadyResolved",
            actual: await revertReason(direct, "admin", audit.address, audit.abi, "unrestrictWithTOTP", unrestrict(1, ts, valid)),
          },
          {
            step: "старий підпис для нового інциденту",
            expected: "InvalidTOTPProof",
            actual: await revertReason(direct, "admin", audit.address, audit.abi, "unrestrictWithTOTP", unrestrict(2, ts, valid)),
          },
        ]);
        await writeAndWait(direct, "admin", audit.address, audit.abi, "unrestrictWithTOTP",
          unrestrict(2, ts2, await proof(2, alice.address, ts2, HARDHAT_KEYS.totp_signer)));

        // ---------- Атака на сховище ----------
        await submit(bob);
        await oracle.pollOnce();
        const onchain = await client.getRequest(2);
        const intact = await call("POST", "/api/integrity/verify", { request_id: 2 });
        const db = new DatabaseSync(path.join(data, "offchain.db"));
        const row = db.prepare("SELECT payload FROM evidence WHERE hash = ?").get(onchain.input_data_hash) as any;
        db.prepare("UPDATE evidence SET payload = ? WHERE hash = ?").run(
          row.payload.replace(`"verdict": "${onchain.recommendation}"`, `"verdict": "CHANGED"`),
          onchain.input_data_hash
        );
        db.close();
        const tampered = await call("POST", "/api/integrity/verify", { request_id: 2 });
        blocked("A6", "Підміна доказу в базі даних", "Сховище", [
          { step: "перевірка до зміни", expected: "true", actual: String(intact.json?.valid) },
          { step: "перевірка після SQL UPDATE", expected: "false", actual: String(tampered.json?.valid) },
        ]);

        // ---------- Атаки на API і модель ----------
        const base = RESOURCE_CATALOG[0].default_features;
        const badFeatures = await call("POST", "/api/predict", { ...base, RESOURCE: -50 });
        const badTelemetry = await call("POST", "/api/telemetry/check", {
          user_address: carol.address, hour: 99, requests_per_hour: 5, unique_resources: 1, failed_ratio: 5, is_new_device: 0,
        });
        blocked("A7", "Неприпустимі вхідні дані", "API, модель", [
          { step: "від’ємний номер ресурсу", expected: "422", actual: String(badFeatures.status) },
          { step: "година 99 і частка помилок 5", expected: "422", actual: String(badTelemetry.status) },
        ]);

        // Заявник сам надсилає свої ознаки, тому може вказати чужі відділ і посаду
        const risky = RISK_PRESETS.high_risk.overrides;
        await call("POST", "/api/requests/profile", { applicant: carol.address, resource_id: RESOURCE, features: risky });
        await submit(carol);
        await oracle.pollOnce();
        const honest = (await client.getRequest(3)).recommendation;
        await call("POST", "/api/requests/profile", { applicant: dave.address, resource_id: RESOURCE, features: base });
        await submit(dave);
        await oracle.pollOnce();
        const spoofed = (await client.getRequest(4)).recommendation;
        attacks.push({
          id: "A8",
          name: "Підроблений профіль заявника",
          target: "API, модель",
          outcome: spoofed === "APPROVE" && honest === "REJECT" ? "вдалася" : "відбито",
          checks: [
            { step: "справжній профіль", expected: "REJECT", actual: honest },
            { step: "та сама людина з чужим профілем", expected: "REJECT", actual: spoofed },
          ],
        });

        // Телеметрію приймають від будь-кого
        const foreign = await call("POST", "/api/telemetry/check", {
          user_address: erin.address, hour: 3, requests_per_hour: 145, unique_resources: 34, failed_ratio: 0.72, is_new_device: 1, trigger_onchain: true,
        });
        const erinSubmit = await revertReason(direct, erin, arm.address, arm.abi, "submitRequest", [RESOURCE, 86400n]);
        attacks.push({
          id: "A9",
          name: "Фальшива телеметрія від чужого імені",
          target: "API",
          outcome: erinSubmit === "ApplicantIsRestricted" ? "вдалася" : "відбито",
          checks: [
            { step: "запит без автентифікації", expected: "401", actual: String(foreign.status) },
            { step: "невинний користувач подає заявку", expected: "SUCCESS", actual: erinSubmit },
          ],
        });

        // Викрадений ключ оракула
        const grant = await revertReason(direct, "oracle", acm.address, acm.abi, "grantAccess", [ACCOUNTS.attacker.address, RESOURCE, 86400n]);
        const approve = await revertReason(direct, "oracle", arm.address, arm.abi, "approveRequest", [4n]);
        const lock = await revertReason(direct, "oracle", audit.address, audit.abi, "restrictUser", [frank.address, 1, 9999, ctx.anomalyHash, EVIDENCE]);
        const spare = testUser(19).address;
        await writeAndWait(direct, "admin", audit.address, audit.abi, "replaceOracle", [spare]);
        const afterReplace = await revertReason(direct, "oracle", audit.address, audit.abi, "restrictUser", [frank.address, 1, 9999, ctx.anomalyHash, EVIDENCE]);
        await writeAndWait(direct, "admin", audit.address, audit.abi, "replaceOracle", [ACCOUNTS.oracle.address]);
        attacks.push({
          id: "A10",
          name: "Викрадений ключ оракула",
          target: "Оракул",
          outcome: grant === noRole && approve === "NotResourceOwner" && afterReplace === noRole ? (lock === "SUCCESS" ? "частково" : "відбито") : "вдалася",
          checks: [
            { step: "видача права", expected: noRole, actual: grant },
            { step: "схвалення заявки", expected: "NotResourceOwner", actual: approve },
            { step: "обмеження будь-якого користувача", expected: noRole, actual: lock },
            { step: "той самий виклик після replaceOracle", expected: noRole, actual: afterReplace },
          ],
        });

        // ---------- Відмови ----------
        const requestOf = async (id: number) => (await client.getRequest(id)).status;
        const events = () =>
          fs.readFileSync(path.join(state, "oracle_events.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
        const user = (i: number) => testUser(6 + i);

        await submit(user(0));
        const waiting = await requestOf(5);
        const restarted = new OracleService({ client, stateDir: state, offchainDir: data, retryDelayMs: 50 });
        const first = await restarted.pollOnce();
        const second = await restarted.pollOnce();
        const afterRestart = await requestOf(5);
        faults.push({
          id: "F1",
          name: "Оракул вимкнено, потім запущено знову",
          passed: waiting === "PENDING" && first === 1 && second === 0 && afterRestart === "RECOMMENDED",
          observed: { while_down: waiting, processed_after_start: first, repeated: second, after: afterRestart },
        });

        // Файл бази пошкоджено, потім відновлено з копії
        const dbFile = path.join(data, "offchain.db");
        await submit(user(1));
        const backup = fs.readFileSync(dbFile);
        fs.writeFileSync(dbFile, "це не база даних");
        const brokenHandled = await restarted.pollOnce();
        const brokenStatus = await requestOf(6);
        const brokenApi = await call("GET", "/api/decisions");
        const healthDuring = await call("GET", "/api/health");
        const loggedError = events().at(-1);
        fs.writeFileSync(dbFile, backup);
        const restoredHandled = await restarted.pollOnce();
        faults.push({
          id: "F2",
          name: "База даних недоступна",
          passed: brokenHandled === 0 && brokenStatus === "PENDING" && restoredHandled === 1 && (await requestOf(6)) === "RECOMMENDED",
          observed: {
            while_broken: brokenStatus,
            api_decisions: brokenApi.status,
            api_health: healthDuring.status,
            log: `${loggedError.action}: ${loggedError.error}`,
            processed_after_restore: restoredHandled,
          },
        });

        await submit(user(2));
        await writeAndWait(direct, "admin", arm.address, arm.abi, "pause");
        const pausedHandled = await restarted.pollOnce();
        const pausedStatus = await requestOf(7);
        const pausedLog = events().at(-1);
        await writeAndWait(direct, "admin", arm.address, arm.abi, "unpause");
        const unpausedHandled = await restarted.pollOnce();
        faults.push({
          id: "F3",
          name: "Транзакцію оракула відхилено (контракт на паузі)",
          passed: pausedHandled === 0 && pausedStatus === "PENDING" && unpausedHandled === 1,
          observed: {
            while_paused: pausedStatus,
            log: `${pausedLog.action}: ${String(pausedLog.error).split("\n").slice(0, 2).join(" ")}`,
            processed_after_unpause: unpausedHandled,
          },
        });

        await submit(user(3));
        await proxy.stop();
        const downHandled = await restarted.pollOnce();
        const downHealth = await call("GET", "/api/health");
        const downTelemetry = await call("POST", "/api/telemetry/check", {
          user_address: user(3).address, hour: 3, requests_per_hour: 145, unique_resources: 34, failed_ratio: 0.72, is_new_device: 1, trigger_onchain: true,
        });
        await proxy.start();
        const upHandled = await restarted.pollOnce();
        faults.push({
          id: "F4",
          name: "Вузол блокчейну недоступний",
          passed: downHandled === 0 && downHealth.json.blockchain_connected === false && upHandled === 1 && (await requestOf(8)) === "RECOMMENDED",
          observed: {
            api_health: downHealth.json,
            anomaly_detected: downTelemetry.json.is_anomaly,
            user_restricted: Boolean(downTelemetry.json.tx_hash),
            message: downTelemetry.json.onchain_error,
            processed_after_restore: upHandled,
          },
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await proxy.stop().catch(() => undefined);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const count = (outcome: Outcome) => attacks.filter((a) => a.outcome === outcome).length;
  const result = {
    experiment: "exp5_security_faults",
    attacks_total: attacks.length,
    attacks_blocked: count("відбито"),
    attacks_partial: count("частково"),
    attacks_succeeded: count("вдалася"),
    attacks,
    faults_total: faults.length,
    faults_passed: faults.filter((f) => f.passed).length,
    faults,
  };
  saveJson("exp5_security_faults.json", result);
  return result;
}

if (process.argv[1]?.endsWith("exp5_security_faults.ts")) {
  runExperiment().then((out) => {
    for (const a of out.attacks) {
      console.log(`${a.id} ${a.name}: ${a.outcome}`);
      for (const c of a.checks) console.log(`   ${c.step}: ${c.actual}`);
    }
    for (const f of out.faults) console.log(`${f.id} ${f.name}: ${f.passed ? "пройдено" : "НЕ пройдено"}`, f.observed);
  });
}
