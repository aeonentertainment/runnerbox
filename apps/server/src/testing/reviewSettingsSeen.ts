import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClientRuntime, RunnerboxClient } from "@runnerbox/client-runtime";
import { DEFAULT_REVIEW_RULES } from "@runnerbox/contracts";
import type * as Effect from "effect/Effect";

// A repository in an account no test policy approves for Connect.
const UNAPPROVED_REPO = "someone/else";

// Turns reviews on for UNAPPROVED_REPO in `stateDir`, as the owner would on the machine, so rules
// changed through Connect would reach it.
export async function reviewUnapprovedRepo(stateDir: string) {
  const serverDir = join(stateDir, ".server");
  await mkdir(serverDir, { recursive: true });
  await writeFile(join(serverDir, "reviews.json"), JSON.stringify({ v: 1, repos: [UNAPPROVED_REPO] }));
}

// A client's connection to `environmentId` once it has connected or stopped trying for now.
export async function connectionSettled(runtime: ClientRuntime, environmentId: string) {
  const deadline = Date.now() + 5_000;
  const current = () => runtime.store.getState().connections[environmentId];
  while (current()?.status !== "connected" && current()?.status !== "disconnected" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  return current();
}

// What a person on a client's live session to `environmentId` meets in the review settings: the
// session's scopes, whether the server's view offers the controls, and what the page shows for
// turning off an unapproved account's repository and for saving rules.
export async function reviewSettingsSeen(runtime: ClientRuntime, environmentId: string) {
  const connection = runtime.store.getState().connections[environmentId];
  if (connection?.status !== "connected") throw new Error(`Not connected: ${connection?.status}.`);
  // As the settings page words a failed write.
  const shown = (write: (client: RunnerboxClient) => Effect.Effect<unknown, unknown>) => runtime.run(environmentId, write).then(() => "saved", (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)));
  return {
    scopes: connection.scopes,
    canConfigure: (await runtime.run(environmentId, (client) => client["reviews.status"]())).canConfigure,
    setRepo: await shown((client) => client["reviews.setRepo"]({ repo: UNAPPROVED_REPO, review: false })),
    setRules: await shown((client) => client["reviews.setRules"]({ rules: DEFAULT_REVIEW_RULES })),
  };
}
