import { AbiCoder, getBytes, keccak256, Signer } from "ethers";

export interface TotpProof {
  proofHash: string;
  signature: string;
}

export async function signTotpProof(
  totpSigner: Signer,
  chainId: bigint,
  oracleAddress: string,
  incidentId: bigint,
  user: string,
  securityAdmin: string,
  totpTimestamp: bigint
): Promise<TotpProof> {
  const encoded = AbiCoder.defaultAbiCoder().encode(
    ["uint256", "address", "uint256", "address", "address", "uint64"],
    [chainId, oracleAddress, incidentId, user, securityAdmin, totpTimestamp]
  );
  const proofHash = keccak256(encoded);
  const signature = await totpSigner.signMessage(getBytes(proofHash));
  return { proofHash, signature };
}
