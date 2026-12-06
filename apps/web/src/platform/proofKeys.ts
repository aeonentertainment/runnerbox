import { createProof, createProofKey, type ProofKey } from "@runnerbox/connect/dpop";
import { randomId } from "../lib/randomId.ts";

// Each connection makes a key and needs it only while that connection lasts, so a few recent ones
// are kept and older ones dropped, which also bounds a reconnect loop. As the desktop app's main.
const KEPT = 16;

// DPoP keys made in the page with WebCrypto. The private key can't be exported and lives only in
// this closure, so it goes when the page does.
export function proofKeys() {
  const keys = new Map<string, ProofKey>();
  return {
    async createProofKey() {
      const key = await createProofKey();
      const keyId = randomId();
      keys.set(keyId, key);
      for (const old of [...keys.keys()].slice(0, Math.max(0, keys.size - KEPT))) keys.delete(old);
      return { keyId, thumbprint: key.thumbprint };
    },
    async prove(keyId: string, request: { readonly method: string; readonly url: string }) {
      const key = keys.get(keyId);
      if (!key) throw new Error("That proof key is gone. Reconnect to make a new one.");
      return createProof(key, request);
    },
    forget() {
      keys.clear();
    },
  };
}
