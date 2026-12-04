import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { relayClient } from "@runnerbox/connect/relay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import type { GitHubReply } from "../github/githubRequest.ts";
import * as RelayGitHub from "../github/RelayGitHub.ts";
import * as QueueConfig from "../runners/QueueConfig.ts";
import * as PostingCredential from "./PostingCredential.ts";
import * as ReviewStatus from "./ReviewStatus.ts";

// Which credential writes go out with, on a fake clock, with a linked relay that offers passes and
// answers each with the expiry the test sets, and a stand-in for GitHub's status endpoint that takes
// the owner's token and refuses every pass with 403.

const ORIGIN = "https://relay.example";
const target: RelayGitHub.RelayTarget = {
  linked: { relayUrl: ORIGIN, relayIssuer: ORIGIN, relayPublicKey: "", cloudUserId: "user_example", httpBaseUrl: "https://example.invalid", connectorToken: "", tunnelPort: 1, linkedAt: "1970-01-01T00:00:00Z", relayChecksGitHubAccess: true },
  origin: ORIGIN,
  slug: "example",
  account: "someone",
  key: "example",
};

async function start() {
  const relay = { asked: 0, expiresAt: "9999-01-01T00:00:00Z" };
  const client = {
    ...relayClient(ORIGIN),
    githubPass: async () => {
      relay.asked += 1;
      return { repository: "owner/name", token: `pass-${relay.asked}`, expiresAt: relay.expiresAt };
    },
  };
  const relayGitHub = Layer.succeed(RelayGitHub.RelayGitHub, {
    target: Effect.succeed(target),
    ready: () => Effect.succeed({ kind: "ready", relay: client, token: "owner" }),
    prove: () => Effect.succeed("proof"),
  });
  const github: { readonly statuses: Array<string> } = { statuses: [] };
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const by = request.headers.authorization ?? "";
      github.statuses.push(by);
      response.writeHead(by === "Bearer owner" ? 201 : 403, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const queue = QueueConfig.layerTest({ apiBase: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, reportEnvPath: "/nonexistent/report.env", timing: { pollMs: 50, slowMs: 200, maxBackoffMs: 400, idleMs: 200, checkMs: 20 } });
  const scope = Effect.runSync(Scope.make());
  const services = ReviewStatus.layer.pipe(Layer.provideMerge(PostingCredential.layer), Layer.provide(relayGitHub), Layer.provide(queue));
  const context = await Effect.runPromise(Layer.buildWithScope(Layer.mergeAll(TestClock.layer(), services), scope));
  const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect.pipe(Effect.provide(context)));
  const credential = Context.get(context, PostingCredential.PostingCredential);
  return {
    relay,
    github,
    statuses: Context.get(context, ReviewStatus.ReviewStatus),
    run,
    by: async () => (await run(credential.of("owner/name", "owner"))).token,
    // One write, which GitHub answers with `answer` for whichever token it's made with.
    write: async (answer: (token: string) => GitHubReply) => {
      const sent: string[] = [];
      const { reply } = await run(
        credential.write("owner/name", "owner", async (token) => {
          sent.push(token);
          return answer(token);
        }),
      );
      return { sent, reply };
    },
    later: (minutes: number) => run(TestClock.adjust(`${minutes * 60_000} millis`)),
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("a pass is let go 5 minutes before an hour after it came, however far off the relay says it ends", async () => {
  const subject = await start();
  try {
    assert.equal(await subject.by(), "pass-1");
    await subject.later(54);
    assert.deepEqual([await subject.by(), subject.relay.asked], ["pass-1", 1]);
    await subject.later(2);
    assert.deepEqual([await subject.by(), subject.relay.asked], ["pass-2", 2]);

    // A sooner end the relay gives is kept: this one is asked for at minute 111 and ends at 131.
    subject.relay.expiresAt = new Date(131 * 60_000).toISOString();
    await subject.later(55);
    assert.deepEqual([await subject.by(), subject.relay.asked], ["pass-3", 3]);
    await subject.later(14);
    assert.deepEqual([await subject.by(), subject.relay.asked], ["pass-3", 3]);
    subject.relay.expiresAt = "9999-01-01T00:00:00Z";
    await subject.later(2);
    assert.deepEqual([await subject.by(), subject.relay.asked], ["pass-4", 4]);
  } finally {
    await subject.close();
  }
});

test("a write GitHub refuses with the pass is made again with the owner's token, and the relay isn't asked for 10 minutes", async () => {
  const subject = await start();
  try {
    const rejectsPasses = (status: 401 | 403) => (token: string): GitHubReply => (token === "owner" ? { kind: "ok", body: {} } : status === 401 ? { kind: "refused", status } : { kind: "error", status, message: "GitHub answered 403" });
    const first = await subject.write(rejectsPasses(401));
    assert.deepEqual(first, { sent: ["pass-1", "owner"], reply: { kind: "ok", body: {} } });

    // Without a pass, every write goes once, with the owner's token, and the relay isn't asked.
    await subject.later(9);
    assert.deepEqual((await subject.write(rejectsPasses(403))).sent, ["owner"]);
    assert.equal(subject.relay.asked, 1);

    // After the wait a new pass is asked for, and a 403 drops it the same way.
    await subject.later(2);
    assert.deepEqual((await subject.write(rejectsPasses(403))).sent, ["pass-2", "owner"]);
    assert.equal(await subject.by(), "owner");

    // Any other answer is the write's own, and isn't made again.
    await subject.later(11);
    const down: GitHubReply = { kind: "error", status: 502, message: "GitHub answered 502" };
    assert.deepEqual(await subject.write(() => down), { sent: ["pass-3"], reply: down });
    assert.equal(await subject.by(), "pass-3");
  } finally {
    await subject.close();
  }
});

test("statuses GitHub refuses with a pass are set with the owner's token, and never count as GitHub refusing the repository's statuses", async () => {
  const subject = await start();
  try {
    const heads = [1, 2].map((number) => ({ repo: "owner/name", number, sha: number.toString(16).padStart(40, "0"), base: "main" }));
    for (let pass = 0; pass < 3; pass += 1) {
      for (const head of heads) await subject.run(subject.statuses.claim(head, { state: "pending", description: "Waiting" }, false));
      await subject.run(subject.statuses.settle("owner", heads, () => true, ["owner/name"]));
    }
    // One try with the pass, then each status once with the owner's token, and nothing after.
    assert.deepEqual(subject.github.statuses, ["Bearer pass-1", "Bearer owner", "Bearer owner"]);
    assert.deepEqual(await subject.run(subject.statuses.forbidden), []);
  } finally {
    await subject.close();
  }
});
