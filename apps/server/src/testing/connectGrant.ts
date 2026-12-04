import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Owner } from "@runnerbox/contracts";
import type { ConnectGrant } from "../auth/AuthStore.ts";

const LINKED_AT = "2026-12-01T00:00:00.000Z";

// What a member's Connect credential minted through the test link carries.
export const TEST_GRANT: ConnectGrant = { ownerId: "user_example", memberId: "user_example", role: "member", grantedAt: 0, linkedAt: LINKED_AT };

// Leaves `stateDir` linked for `owner`, TEST_GRANT's by default, to a relay nothing answers for,
// with bounds that let admins change review settings, so a session granted for that owner works
// through the tunnel. Returns the link's file, for a test to remove.
export async function writeTestLink(stateDir: string, owner: Owner = { kind: "user", id: TEST_GRANT.ownerId }) {
  const path = join(stateDir, ".server", "connect.json");
  const link = { relayUrl: "https://relay.example.com", relayIssuer: "https://relay.example.com", relayPublicKey: "unused", cloudUserId: owner.id, owner, httpBaseUrl: "https://rbx-1.example.com", connectorToken: "not-a-real-connector-token", tunnelPort: 1, linkedAt: LINKED_AT };
  await writeFile(join(stateDir, ".server", "connect-policy.json"), JSON.stringify({ v: 1, linkedAt: LINKED_AT, membersOnly: false, githubAccounts: [] }), { mode: 0o600 });
  await writeFile(path, JSON.stringify(link), { mode: 0o600 });
  return path;
}
