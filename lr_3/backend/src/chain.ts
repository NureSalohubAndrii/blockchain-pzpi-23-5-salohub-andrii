import fs from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  hexToString,
  http,
  parseAbiItem,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT_DIR } from "./storage.js";

const DEFAULT_DEPLOYMENT_PATH = path.join(ROOT_DIR, "blockchain", "deployments", "localhost.json");
const ARTIFACTS_BASE = path.join(ROOT_DIR, "blockchain", "artifacts", "contracts");

const REQUEST_STATUS_NAMES = [
  "NONE",
  "PENDING",
  "RECOMMENDED",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
];

const RECOMMENDATION_NAMES = ["NONE", "APPROVE", "REJECT"];

export interface DeploymentInfo {
  network: string;
  chainId: number;
  deployedAt?: string;
  accounts: Record<string, string>;
  contracts: {
    accessControlManager: string;
    accessRequestManager: string;
    auditAndRestrictionOracle: string;
  };
  models?: Record<string, string>;
  resources?: Record<string, any>;
}

function loadAbi(fileName: string, contractName: string): Abi {
  const abiPath = path.join(ARTIFACTS_BASE, fileName, `${contractName}.json`);
  return JSON.parse(fs.readFileSync(abiPath, "utf-8")).abi as Abi;
}

function decodeBytes32Text(hexVal: Hex): string {
  return hexToString(hexVal, { size: 32 }).replace(/\u0000+$/g, "");
}

export class BlockchainClient {
  public readonly rpcUrl: string;
  public readonly deploymentPath: string;
  public publicClient: ReturnType<typeof createPublicClient>;
  public deployment: DeploymentInfo | null = null;
  public acmAbi: Abi | null = null;
  public armAbi: Abi | null = null;
  public auditAbi: Abi | null = null;
  private deploymentMtimeMs: number = 0;

  constructor(rpcUrl?: string, deploymentPath?: string) {
    this.rpcUrl = rpcUrl || process.env.RPC_URL || "http://127.0.0.1:8545";
    this.deploymentPath = deploymentPath || process.env.DEPLOYMENT_PATH || DEFAULT_DEPLOYMENT_PATH;
    this.publicClient = createPublicClient({ transport: http(this.rpcUrl, { timeout: 10000 }), cacheTime: 0 });
    this.reload();
  }

  reload(): boolean {
    if (!fs.existsSync(this.deploymentPath)) {
      return false;
    }
    try {
      const stat = fs.statSync(this.deploymentPath);
      this.deployment = JSON.parse(fs.readFileSync(this.deploymentPath, "utf-8")) as DeploymentInfo;
      this.deploymentMtimeMs = stat.mtimeMs;
      this.acmAbi = loadAbi("AccessControlManager.sol", "AccessControlManager");
      this.armAbi = loadAbi("AccessRequestManager.sol", "AccessRequestManager");
      this.auditAbi = loadAbi("AuditAndRestrictionOracle.sol", "AuditAndRestrictionOracle");
      return true;
    } catch {
      return false;
    }
  }

  async isReady(): Promise<boolean> {
    if (fs.existsSync(this.deploymentPath)) {
      try {
        const mtime = fs.statSync(this.deploymentPath).mtimeMs;
        if (!this.deployment || mtime !== this.deploymentMtimeMs) {
          this.reload();
        }
      } catch {
        // ignore transient read error while deploy.ts writes file
      }
    } else if (!this.deployment) {
      return false;
    }
    if (!this.deployment) {
      return false;
    }
    try {
      await this.publicClient.getBlockNumber();
      return true;
    } catch {
      return false;
    }
  }

  async getBlockNumber(): Promise<number> {
    return Number(await this.publicClient.getBlockNumber());
  }

  async getChainId(): Promise<number> {
    return Number(await this.publicClient.getChainId());
  }

  async getLatestTimestamp(): Promise<number> {
    const block = await this.publicClient.getBlock({ blockTag: "latest" });
    return Number(block.timestamp);
  }

  private getOracleWallet() {
    const rawKey = process.env.ORACLE_PRIVATE_KEY || "";
    if (!rawKey) {
      throw new Error("ORACLE_PRIVATE_KEY is not configured in environment");
    }
    const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as Hex;
    const account = privateKeyToAccount(key);
    const wallet = createWalletClient({
      account,
      transport: http(this.rpcUrl, { timeout: 15000 }),
    });
    return { account, wallet };
  }

  private addresses() {
    if (!this.deployment) {
      throw new Error("Deployment not loaded");
    }
    return {
      acm: getAddress(this.deployment.contracts.accessControlManager),
      arm: getAddress(this.deployment.contracts.accessRequestManager),
      audit: getAddress(this.deployment.contracts.auditAndRestrictionOracle),
    };
  }

  async getRequest(requestId: number) {
    const { arm } = this.addresses();
    const req: any = await this.publicClient.readContract({
      address: arm,
      abi: this.armAbi!,
      functionName: "getRequest",
      args: [BigInt(requestId)],
    });
    const statusCode = Number(req.status ?? req[2]);
    const recCode = Number(req.recommendation ?? req[3]);
    const conf = Number(req.confidenceScore ?? req[4]);
    return {
      request_id: requestId,
      applicant: String(req.applicant ?? req[0]),
      duration_seconds: Number(req.durationSeconds ?? req[1]),
      status_code: statusCode,
      status: REQUEST_STATUS_NAMES[statusCode] ?? "UNKNOWN",
      recommendation_code: recCode,
      recommendation: RECOMMENDATION_NAMES[recCode] ?? "NONE",
      confidence_score: conf,
      confidence_pct: Number((conf / 100.0).toFixed(2)),
      created_at: Number(req.createdAt ?? req[5]),
      deadline: Number(req.deadline ?? req[6]),
      resource_id: String(req.resourceId ?? req[7]),
      model_version: String(req.modelVersion ?? req[8]),
      input_data_hash: String(req.inputDataHash ?? req[9]),
      reason_hash: String(req.reasonHash ?? req[10]),
    };
  }

  async getAllRequests() {
    const { arm } = this.addresses();
    const total = Number(
      await this.publicClient.readContract({
        address: arm,
        abi: this.armAbi!,
        functionName: "requestCount",
      })
    );
    const out = [];
    for (let i = 1; i <= total; i++) {
      out.push(await this.getRequest(i));
    }
    return out;
  }

  async getIncident(incidentId: number) {
    const { audit } = this.addresses();
    const rec: any = await this.publicClient.readContract({
      address: audit,
      abi: this.auditAbi!,
      functionName: "getIncident",
      args: [BigInt(incidentId)],
    });
    const score = Number(rec.anomalyScore ?? rec[2]);
    return {
      incident_id: incidentId,
      user: String(rec.user ?? rec[0]),
      timestamp: Number(rec.timestamp ?? rec[1]),
      anomaly_score: score,
      anomaly_pct: Number((score / 100.0).toFixed(2)),
      reason_code: Number(rec.reasonCode ?? rec[3]),
      resolved: Boolean(rec.resolved ?? rec[4]),
      model_version: String(rec.modelVersion ?? rec[5]),
      input_data_hash: String(rec.inputDataHash ?? rec[6]),
    };
  }

  async getAllIncidents() {
    const { audit } = this.addresses();
    const total = Number(
      await this.publicClient.readContract({
        address: audit,
        abi: this.auditAbi!,
        functionName: "incidentCount",
      })
    );
    const out = [];
    for (let i = 1; i <= total; i++) {
      out.push(await this.getIncident(i));
    }
    return out;
  }

  async getRegisteredModels() {
    const { arm, audit } = this.addresses();
    const accessHistoryHashes = (await this.publicClient.readContract({
      address: arm,
      abi: this.armAbi!,
      functionName: "getModelVersionHistory",
    })) as Hex[];

    const accessHistory = [];
    for (const h of accessHistoryHashes) {
      const info: any = await this.publicClient.readContract({
        address: arm,
        abi: this.armAbi!,
        functionName: "getModelVersion",
        args: [h],
      });
      accessHistory.push({
        model_version: h,
        model_type: decodeBytes32Text((info.modelType ?? info[0]) as Hex),
        registered_at: Number(info.registeredAt ?? info[1]),
        active: Boolean(info.active ?? info[2]),
      });
    }

    const anomalyHistoryHashes = (await this.publicClient.readContract({
      address: audit,
      abi: this.auditAbi!,
      functionName: "getModelVersionHistory",
    })) as Hex[];

    const anomalyHistory = [];
    for (const h of anomalyHistoryHashes) {
      const info: any = await this.publicClient.readContract({
        address: audit,
        abi: this.auditAbi!,
        functionName: "getModelVersion",
        args: [h],
      });
      anomalyHistory.push({
        model_version: h,
        model_type: decodeBytes32Text((info.modelType ?? info[0]) as Hex),
        registered_at: Number(info.registeredAt ?? info[1]),
        active: Boolean(info.active ?? info[2]),
      });
    }

    const accessActive = (await this.publicClient.readContract({
      address: arm,
      abi: this.armAbi!,
      functionName: "activeModelVersion",
    })) as Hex;
    const anomalyActive = (await this.publicClient.readContract({
      address: audit,
      abi: this.auditAbi!,
      functionName: "activeModelVersion",
    })) as Hex;

    return {
      access_active: accessActive,
      access_history: accessHistory,
      anomaly_active: anomalyActive,
      anomaly_history: anomalyHistory,
    };
  }

  async sendRecommendation(params: {
    requestId: number;
    recommendationCode: number;
    confidenceBps: number;
    modelVersionHex: string;
    inputHashHex: string;
  }): Promise<Hex> {
    const { arm } = this.addresses();
    const { account, wallet } = this.getOracleWallet();
    const txHash = await wallet.writeContract({
      chain: null,
      account,
      address: arm,
      abi: this.armAbi!,
      functionName: "attachRecommendation",
      args: [
        BigInt(params.requestId),
        params.recommendationCode,
        params.confidenceBps,
        params.modelVersionHex as Hex,
        params.inputHashHex as Hex,
      ],
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new Error(`Transaction reverted: ${txHash}`);
    }
    return txHash;
  }

  async sendRestrictUser(params: {
    userAddress: string;
    reasonCode: number;
    anomalyBps: number;
    modelVersionHex: string;
    inputHashHex: string;
  }): Promise<{ txHash: Hex; incidentId: number }> {
    const { audit } = this.addresses();
    const { account, wallet } = this.getOracleWallet();
    const txHash = await wallet.writeContract({
      chain: null,
      account,
      address: audit,
      abi: this.auditAbi!,
      functionName: "restrictUser",
      args: [
        getAddress(params.userAddress),
        params.reasonCode,
        params.anomalyBps,
        params.modelVersionHex as Hex,
        params.inputHashHex as Hex,
      ],
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new Error(`Transaction reverted: ${txHash}`);
    }
    const incidentId = Number(
      await this.publicClient.readContract({
        address: audit,
        abi: this.auditAbi!,
        functionName: "incidentCount",
      })
    );
    return { txHash, incidentId };
  }

  async getTransactionInfo(hash: Hex) {
    try {
      const receipt = await this.publicClient.getTransactionReceipt({ hash });
      return {
        tx_hash: receipt.transactionHash,
        status: receipt.status,
        block_number: Number(receipt.blockNumber),
        from: receipt.from,
        to: receipt.to,
        gas_used: Number(receipt.gasUsed),
        log_count: receipt.logs.length,
      };
    } catch {
      return null;
    }
  }

  // Знаходить уже записану рекомендацію, якщо підтвердження транзакції загубилося
  async findRecommendationTx(requestId: number): Promise<Hex | null> {
    const { arm } = this.addresses();
    const logs = await this.publicClient.getLogs({
      address: arm,
      event: parseAbiItem(
        "event RecommendationAttached(uint256 indexed requestId, uint8 recommendation, uint16 confidenceScore, bytes32 modelVersion, bytes32 inputDataHash)"
      ),
      args: { requestId: BigInt(requestId) },
      fromBlock: 0n,
      toBlock: "latest",
    });
    return logs[0]?.transactionHash ?? null;
  }

  async getRequestSubmittedLogs(fromBlock: bigint, toBlock: bigint) {
    const { arm } = this.addresses();
    const event = parseAbiItem(
      "event RequestSubmitted(uint256 indexed requestId, address indexed applicant, bytes32 indexed resourceId, uint64 durationSeconds, uint64 deadline)"
    );
    return this.publicClient.getLogs({
      address: arm,
      event,
      fromBlock,
      toBlock,
    });
  }

  async getRecentEvents(fromBlock: bigint = 0n) {
    const { acm, arm, audit } = this.addresses();
    const specs: Array<{ contract: string; address: Address; signature: string }> = [
      {
        contract: "AccessRequestManager",
        address: arm,
        signature:
          "event RequestSubmitted(uint256 indexed requestId, address indexed applicant, bytes32 indexed resourceId, uint64 durationSeconds, uint64 deadline)",
      },
      {
        contract: "AccessRequestManager",
        address: arm,
        signature:
          "event RecommendationAttached(uint256 indexed requestId, uint8 recommendation, uint16 confidenceScore, bytes32 modelVersion, bytes32 inputDataHash)",
      },
      {
        contract: "AccessRequestManager",
        address: arm,
        signature: "event RequestApproved(uint256 indexed requestId, address indexed approver)",
      },
      {
        contract: "AccessRequestManager",
        address: arm,
        signature: "event RequestRejected(uint256 indexed requestId, address indexed reviewer, bytes32 reasonHash)",
      },
      {
        contract: "AccessRequestManager",
        address: arm,
        signature: "event ModelVersionRegistered(bytes32 indexed modelVersion, bytes32 modelType, uint64 registeredAt)",
      },
      {
        contract: "AuditAndRestrictionOracle",
        address: audit,
        signature:
          "event AnomalyDetectedAndRestricted(uint256 indexed incidentId, address indexed user, uint8 reasonCode, uint16 anomalyScore, bytes32 modelVersion, bytes32 inputDataHash)",
      },
      {
        contract: "AuditAndRestrictionOracle",
        address: audit,
        signature: "event UserUnrestrictedByAdmin(uint256 indexed incidentId, address indexed user, address indexed admin)",
      },
      {
        contract: "AuditAndRestrictionOracle",
        address: audit,
        signature:
          "event AuditBatchAnchored(uint256 indexed batchId, bytes32 indexed merkleRoot, uint32 recordCount, uint64 fromTimestamp, uint64 toTimestamp)",
      },
      {
        contract: "AccessControlManager",
        address: acm,
        signature: "event AccessGranted(address indexed user, bytes32 indexed resourceId, uint64 expirationTimestamp)",
      },
      {
        contract: "AccessControlManager",
        address: acm,
        signature: "event AccessRevoked(address indexed user, bytes32 indexed resourceId, address indexed revokedBy)",
      },
    ];

    const events: Array<Record<string, any>> = [];
    for (const spec of specs) {
      try {
        const logs = await this.publicClient.getLogs({
          address: spec.address,
          event: parseAbiItem(spec.signature) as any,
          fromBlock,
          toBlock: "latest",
        });
        for (const log of logs as any[]) {
          const cleanArgs: Record<string, any> = {};
          for (const [k, v] of Object.entries(log.args ?? {})) {
            cleanArgs[k] = typeof v === "bigint" ? Number(v) : v;
          }
          events.push({
            contract: spec.contract,
            event: log.eventName,
            block_number: Number(log.blockNumber),
            log_index: Number(log.logIndex),
            tx_hash: log.transactionHash,
            args: cleanArgs,
          });
        }
      } catch {
        continue;
      }
    }
    events.sort((a, b) => b.block_number - a.block_number || b.log_index - a.log_index);
    return events.slice(0, 80);
  }
}
