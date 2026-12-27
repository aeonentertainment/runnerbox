import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ServerPaths from "../../config/ServerPaths.ts";
import * as QueueConfig from "../../runners/QueueConfig.ts";
import { integrityOf, packageArchive, tarEntry } from "../../testing/packageArchive.ts";
import { MAX_PACKAGES_PER_REVIEW, ReviewPackages, layer } from "./ReviewPackages.ts";

const good = packageArchive(tarEntry("package/index.js", "export {};\n"));
const events: string[] = [];
let slowRelease = () => {};
const registry = createServer((request, response) => {
  const url = request.url ?? "";
  events.push(`asked ${url}`);
  request.on("close", () => events.push(`closed ${url}`));
  if (url.startsWith("/slow/")) {
    // Held until the test lets it go, or the caller gives up.
    slowRelease = () => response.writeHead(200).end(good);
    return;
  }
  response.writeHead(200).end(url.startsWith("/bad") ? packageArchive(tarEntry("package/index.js", "steal();\n")) : good);
});
await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
const address = registry.address();
const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;

const root = await mkdtemp(join(tmpdir(), "runnerbox-review-packages-"));
after(async () => {
  await new Promise((resolve) => registry.close(resolve));
  await rm(root, { recursive: true, force: true });
});
const repo = join(root, "repo");
const names = [...Array.from({ length: 40 }, (_, index) => `bad${index}`), "slow", "plain", "stored"];
execFileSync("git", ["init", "--quiet", repo]);
await writeFile(join(repo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries(names.map((name) => [`node_modules/${name}`, { version: "1.0.0", resolved: `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`, integrity: integrityOf(good) }])) }));
execFileSync("git", ["add", "."], { cwd: repo });
execFileSync("git", ["-c", "user.email=x@example.com", "-c", "user.name=x", "commit", "--quiet", "-m", "lock"], { cwd: repo });
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

const services = layer.pipe(
  Layer.provide(ServerPaths.layer(join(root, "state"))),
  Layer.provide(QueueConfig.layerTest({ apiBase: base, reportEnvPath: "/nonexistent", timing: { pollMs: 1000, slowMs: 1000, maxBackoffMs: 1000, idleMs: 1000, checkMs: 1000 }, registries: { npm: base, crates: base } })),
);
const run = <A, E>(effect: Effect.Effect<A, E, ReviewPackages>) => Effect.runPromise(Effect.scoped(effect.pipe(Effect.provide(services))));
const reviewed = (session: string) => ({ dir: repo, commit, repo: "owner/name", session });
const waitFor = async (ready: () => boolean) => {
  for (let tries = 0; tries < 200 && !ready(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
};

test("a review's packages count toward its cap before they're fetched, failures included, however many it asks for at once", async () => {
  const outcomes = await run(
    Effect.gen(function* () {
      const packages = yield* ReviewPackages;
      return yield* Effect.all(
        names.slice(0, 40).map((name) => packages.open(reviewed("at-once"), { name }).pipe(Effect.match({ onSuccess: () => "opened", onFailure: (refused) => refused.message }))),
        { concurrency: "unbounded" },
      );
    }),
  );
  assert.equal(outcomes.filter((outcome) => /doesn't match the lockfile's hash/.test(outcome)).length, MAX_PACKAGES_PER_REVIEW);
  assert.equal(outcomes.filter((outcome) => /already opened 30 packages/.test(outcome)).length, 40 - MAX_PACKAGES_PER_REVIEW);
  assert.equal(events.filter((event) => event.startsWith("asked /bad")).length, MAX_PACKAGES_PER_REVIEW);
});

test("a call given up stops its fetch, and the next fetch waits for it to end; a stored package doesn't wait at all", async () => {
  events.length = 0;
  await run(
    Effect.gen(function* () {
      const packages = yield* ReviewPackages;
      yield* packages.open(reviewed("first"), { name: "stored" });
      const slow = yield* packages.open(reviewed("second"), { name: "slow" }).pipe(Effect.forkChild);
      yield* Effect.promise(() => waitFor(() => events.includes("asked /slow/-/slow-1.0.0.tgz")));
      // Already stored: opened while the slow fetch holds the one place.
      const started = Date.now();
      yield* packages.open(reviewed("third"), { name: "stored" });
      assert.ok(Date.now() - started < 1000);
      const plain = yield* packages.open(reviewed("third"), { name: "plain" }).pipe(Effect.forkChild);
      yield* Effect.sleep("100 millis");
      assert.ok(!events.includes("asked /plain/-/plain-1.0.0.tgz"), "the next fetch waits its turn");
      yield* Fiber.interrupt(slow);
      yield* Fiber.join(plain);
    }),
  );
  slowRelease();
  // The given-up fetch was aborted before the next one was asked for.
  assert.ok(events.indexOf("closed /slow/-/slow-1.0.0.tgz") < events.indexOf("asked /plain/-/plain-1.0.0.tgz"), events.join(", "));
});
