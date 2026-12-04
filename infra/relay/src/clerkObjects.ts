import type { Owner } from "@runnerbox/contracts";
import * as Schema from "effect/Schema";
import { Refusal } from "./http.ts";

// Whether a person or organization is gone from Clerk, asked of the Backend API before the relay
// deletes what it holds for them. A webhook only says something happened; this is the truth.
// Gone means Clerk's 404 naming `resource_not_found`, nothing less: a 404 from anything in between,
// or any other answer, is unknown, and the delivery is retried.

export interface ClerkObjects {
  isGone(owner: Owner): Promise<boolean>;
}

const TIMEOUT_MS = 5_000;
const NotFound = Schema.Struct({ errors: Schema.Array(Schema.Struct({ code: Schema.String })) });
const decodeNotFound = Schema.decodeUnknownOption(NotFound);

export function clerkObjects(config: { secretKey: string; fetch: typeof fetch; apiBase?: string }): ClerkObjects {
  const base = (config.apiBase ?? "https://api.clerk.com").replace(/\/+$/, "");
  return {
    async isGone(owner) {
      const path = owner.kind === "org" ? "organizations" : "users";
      const response = await config
        .fetch(`${base}/v1/${path}/${encodeURIComponent(owner.id)}`, { headers: { authorization: `Bearer ${config.secretKey}` }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) })
        .catch(() => null);
      if (response?.ok) return false;
      if (response?.status === 404) {
        const body = decodeNotFound(await response.json().catch(() => null));
        if (body._tag === "Some" && body.value.errors.some((error) => error.code === "resource_not_found")) return true;
      }
      throw new Refusal(503, "clerk_unavailable");
    },
  };
}
