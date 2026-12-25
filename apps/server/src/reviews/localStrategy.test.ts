import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_REVIEW_RULES } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import { startFakeModelServer } from "../testing/fakeModelServer.ts";
import { makeReviewFixture } from "../testing/reviewFixture.ts";
import { localStrategy } from "./localStrategy.ts";
import { reviewableDiff } from "./reviewableDiff.ts";

const FILE = (name: string) => `export function ${name}(value: string | null) {\n  return value?.trim() ?? "";\n}\n`;

test("a local review whose time runs out stops politely: it returns what it has and says what it didn't read or settle", async () => {
  const root = await mkdtemp(join(tmpdir(), "rbx-local-review-"));
  // Each answer takes a while, as a model under load does, so the review's time runs out partway.
  const model = await startFakeModelServer({ dialect: "ollama", delayMs: 250, answerFor: () => [{ text: '{"findings":[]}' }] });
  try {
    const code = makeReviewFixture(root, { head: { "src/a.ts": FILE("a"), "src/b.ts": FILE("b"), "src/c.ts": FILE("c") } });
    const pull = { state: "open" as const, repo: "owner/name", number: 7, title: "A change", author: "someone", branch: "fix/a", base: "main", headSha: code.headSha, baseSha: code.baseSha, draft: false, openedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", description: "", additions: 9, deletions: 0, changedFiles: 4 };
    const started = Date.now();
    const result = await Effect.runPromise(
      Effect.scoped(
        localStrategy(
          {
            pull,
            diff: reviewableDiff(code.diff).diff,
            brief: null,
            ruleFiles: null,
            earlier: [],
            rules: DEFAULT_REVIEW_RULES,
            remembered: [],
            code: { dir: join(root, "owner", "name.git"), commit: code.headSha },
            account: { label: "Workstation", model: null, apiKey: null, home: null, local: { url: model.url, kind: "ollama", model: "example-model", contextSize: 32_768, lan: false } },
            limitMs: 2_000,
          },
          { asked: Effect.void, progress: () => Effect.void },
        ),
      ),
    );
    assert.ok(Date.now() - started < 15_000, "it didn't wait out a hung step");
    assert.ok(result.coverage !== undefined);
    assert.equal(result.coverage.parts, 4);
    assert.ok(result.coverage.read < result.coverage.parts);
    assert.ok(result.coverage.skipped.some((skip) => skip.why === "out_of_time"));
  } finally {
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
