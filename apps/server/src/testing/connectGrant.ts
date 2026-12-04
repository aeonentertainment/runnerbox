import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectGrant } from "../auth/AuthStore.ts";

const LINKED_AT = "2026-12-01T00:00:00.000Z";

// What a member's Connect credential minted through the test link carries.
export const TEST_GRANT: ConnectGrant = { ownerId: "user_example", memberId: "user_example", role: "member", grantedAt: 0, linkedAt: LINKED_AT };

// Leaves `stateDir` linked for TEST_GRANT's owner, to a relay nothing answers for, with bounds that
// let admins change review settings, so a session with that grant works through the tunnel.
// Returns the link's file, for a test to remove.
export async function writeTestLink(stateDir: string) {
  const path = join(stateDir, ".server", "connect.json");
  const link = { relayUrl: "https://relay.example.com", relayIssuer: "https://relay.example.com", relayPublicKey: "unused", cloudUserId: TEST_GRANT.ownerId, owner: { kind: "user", id: TEST_GRANT.ownerId }, httpBaseUrl: "https://rbx-1.example.com", connectorToken: "not-a-real-connector-token", tunnelPort: 1, linkedAt: LINKED_AT };
  await writeFile(join(stateDir, ".server", "connect-policy.json"), JSON.stringify({ v: 1, linkedAt: LINKED_AT, membersOnly: false, githubAccounts: [] }), { mode: 0o600 });
  await writeFile(path, JSON.stringify(link), { mode: 0o600 });
  return path;
}
