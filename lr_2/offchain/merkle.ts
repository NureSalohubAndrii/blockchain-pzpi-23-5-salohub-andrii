import { concat, keccak256, toUtf8Bytes } from "ethers";

function hashPair(a: string, b: string): string {
  const [left, right] = a.toLowerCase() <= b.toLowerCase() ? [a, b] : [b, a];
  return keccak256(concat([left, right]));
}

export function hashAuditRecord(record: unknown): string {
  return keccak256(toUtf8Bytes(JSON.stringify(record)));
}

export interface MerkleTreeData {
  root: string;
  leaves: string[];
  getProof: (leafIndex: number) => string[];
}

export function buildMerkleTree(leaves: string[]): MerkleTreeData {
  if (leaves.length === 0) {
    throw new Error("Leaves array cannot be empty");
  }

  const layers: string[][] = [leaves.slice()];

  while (layers[layers.length - 1].length > 1) {
    const current = layers[layers.length - 1];
    const next: string[] = [];

    for (let i = 0; i < current.length; i += 2) {
      if (i + 1 < current.length) {
        next.push(hashPair(current[i], current[i + 1]));
      } else {
        next.push(current[i]);
      }
    }

    layers.push(next);
  }

  const root = layers[layers.length - 1][0];

  function getProof(leafIndex: number): string[] {
    if (leafIndex < 0 || leafIndex >= leaves.length) {
      throw new Error("Leaf index out of bounds");
    }

    const proof: string[] = [];
    let index = leafIndex;

    for (let level = 0; level < layers.length - 1; level++) {
      const layer = layers[level];
      const isRightNode = index % 2 === 1;
      const pairIndex = isRightNode ? index - 1 : index + 1;

      if (pairIndex < layer.length) {
        proof.push(layer[pairIndex]);
      }

      index = Math.floor(index / 2);
    }

    return proof;
  }

  return { root, leaves, getProof };
}
