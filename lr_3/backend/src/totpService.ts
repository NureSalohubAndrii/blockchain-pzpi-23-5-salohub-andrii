import * as OTPAuth from "otpauth";
import { encodeAbiParameters, getAddress, keccak256, parseAbiParameters } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export function getTotpInstance(): OTPAuth.TOTP {
  const secretStr = process.env.TOTP_SECRET;
  if (!secretStr) {
    throw new Error("TOTP_SECRET is not configured");
  }
  return new OTPAuth.TOTP({
    issuer: "AdaptiveAccessControl",
    label: "security-admin@corp.local",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretStr),
  });
}

export function verifyTotpCode(code: string): boolean {
  const cleaned = code.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleaned)) {
    return false;
  }
  const delta = getTotpInstance().validate({ token: cleaned, window: 1 });
  return delta !== null;
}

// Секрет і поточний код віддаються лише в демонстраційному режимі, інакше другий фактор не мав би сенсу
export function getTotpInfo() {
  const info = { issuer: "AdaptiveAccessControl", account: "security-admin@corp.local" };
  if (process.env.TOTP_DEMO !== "true") {
    return { ...info, demo: false };
  }
  const totp = getTotpInstance();
  return { ...info, demo: true, provisioning_uri: totp.toString(), current_demo_code: totp.generate() };
}

export async function signTotpProof(params: {
  chainId: number;
  oracleContractAddress: string;
  incidentId: number;
  userAddress: string;
  adminAddress: string;
  totpTimestamp: number;
  privateKey?: string;
}) {
  const rawKey = params.privateKey || process.env.TOTP_SIGNER_PRIVATE_KEY || "";
  if (!rawKey) {
    throw new Error("TOTP_SIGNER_PRIVATE_KEY is not configured");
  }
  const key = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`;
  const account = privateKeyToAccount(key);

  const encoded = encodeAbiParameters(
    parseAbiParameters("uint256, address, uint256, address, address, uint64"),
    [
      BigInt(params.chainId),
      getAddress(params.oracleContractAddress),
      BigInt(params.incidentId),
      getAddress(params.userAddress),
      getAddress(params.adminAddress),
      BigInt(params.totpTimestamp),
    ]
  );

  const proofHash = keccak256(encoded);
  const signature = await account.signMessage({ message: { raw: proofHash } });

  return {
    proof_hash: proofHash,
    signature,
    signer: account.address,
    totp_timestamp: params.totpTimestamp,
  };
}
