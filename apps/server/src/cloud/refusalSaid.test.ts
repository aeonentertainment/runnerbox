import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RelayError } from "@runnerbox/connect/relay";
import { CloudLinkError } from "./CloudLink.ts";
import { refusalSaid } from "./refusalSaid.ts";

const PLANS = "https://example.com/plans";
const atCap = (maxLinks: number) => new CloudLinkError({ operation: "relay", cause: new RelayError(403, "link_limit_reached", { error: "link_limit_reached", maxLinks }) });

test("a refusal at the link cap names the cap and the unlink command, and plans only where the relay sells them", () => {
  assert.equal(refusalSaid(atCap(3), undefined), "This account or organization already has 3 linked machines, its cap: run `runnerbox unlink` on one of its machines to link this one.");
  assert.equal(
    refusalSaid(atCap(5), PLANS),
    `This account or organization already has 5 linked machines, its cap: run \`runnerbox unlink\` on one of its machines to link this one, or raise the cap with a plan from ${PLANS}.`,
  );
  // The operator's own cap of 0, which no plan raises.
  assert.equal(refusalSaid(atCap(0), PLANS), "This account or organization may link no machines on this relay.");
});

test("a refusal at the relay's free link ceiling says where plans are only when the relay names it", () => {
  const ceiling = new RelayError(403, "free_link_ceiling_reached", { error: "free_link_ceiling_reached" });
  assert.match(refusalSaid(ceiling, undefined) ?? "", /unlinking won't help: its operator has to raise the limit, or a paid plan, where the relay offers one, links past it\.$/);
  assert.match(refusalSaid(ceiling, PLANS) ?? "", new RegExp(`or a plan from ${PLANS} links past it\\.$`));
});

test("any other refusal keeps its code and hint, and a fault that isn't a refusal is left to fail", () => {
  assert.equal(refusalSaid(new RelayError(429, "link_rate_limited"), PLANS), new RelayError(429, "link_rate_limited").message);
  assert.equal(refusalSaid(new CloudLinkError({ operation: "write", cause: new Error("disk full") }), undefined), null);
});

// The relay and its Clerk sign-in, stood in for by a fetch that approves the device code at once
// and refuses the link with RELAY_REFUSAL.
const STUB = `
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input) => {
  const path = new URL(input instanceof Request ? input.url : input).pathname;
  if (path === "/v1/config") return json({ relayIssuer: "https://relay.example.com", clerkFrontendApi: "clerk.example.com", cliClientId: "cli", desktopClientId: "desktop", plansUrl: process.env.RELAY_PLANS_URL });
  if (path === "/oauth/device_authorization") return json({ device_code: "d", user_code: "ABCD", verification_uri: "https://clerk.example.com/device", interval: 0, expires_in: 60 });
  if (path === "/oauth/token") return json({ access_token: "token" });
  if (path === "/v1/link/challenge") return json({ challenge: "c", expiresAt: new Date(Date.now() + 60000).toISOString() });
  if (path === "/v1/link") return json(JSON.parse(process.env.RELAY_REFUSAL), 403);
  return json({ error: "not_found" }, 404);
};`;

test("runnerbox link at the cap prints the sentence alone, with no stack, and exits 1", async () => {
  const home = await mkdtemp(join(tmpdir(), "runnerbox-refusal-"));
  try {
    const cli = new URL("../../../../src/cli.ts", import.meta.url).pathname;
    const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(STUB)}`, cli, "link", "--relay", "https://relay.example.com", "--device"], {
      env: { ...process.env, XDG_STATE_HOME: home, RELAY_REFUSAL: JSON.stringify({ error: "link_limit_reached", maxLinks: 3 }), RELAY_PLANS_URL: PLANS },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    assert.equal(stderr, `${refusalSaid(atCap(3), PLANS)}\n`);
    assert.equal(code, 1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
