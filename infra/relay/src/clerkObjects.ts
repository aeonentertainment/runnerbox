import type { Owner } from "@runnerbox/contracts";
import { Refusal } from "./http.ts";

// Whether a person or organization is gone from Clerk, asked of the Backend API before the relay
// deletes what it holds for them. A webhook only says something happened; this is the truth.

export interface ClerkObjects {
  isGone(owner: Owner): Promise<boolean>;
}

const TIMEOUT_MS = 5_000;

export function clerkObjects(config: { secretKey: string; fetch: typeof fetch; apiBase?: string }): ClerkObjects {
  const base = (config.apiBase ?? "https://api.clerk.com").replace(/\/+$/, "");
  return {
    async isGone(owner) {
      const path = owner.kind === "org" ? "organizations" : "users";
      const response = await config
        .fetch(`${base}/v1/${path}/${encodeURIComponent(owner.id)}`, { headers: { authorization: `Bearer ${config.secretKey}` }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) })
        .catch(() => null);
      if (response?.status === 404) return true;
      if (response?.ok) return false;
      throw new Refusal(503, "clerk_unavailable");
    },
  };
}
