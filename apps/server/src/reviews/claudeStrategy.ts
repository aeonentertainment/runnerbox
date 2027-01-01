import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { SubmittedReview } from "../mcp/reviewTool.ts";
import type { ProviderAdapter, ProviderError } from "../threads/provider/ProviderAdapter.ts";
import { ReviewFailed } from "./ReviewFailed.ts";
import { reviewPrompt, reviewSystemPrompt } from "./reviewPrompt.ts";
import type { ReviewedCode, ReviewStrategy } from "./ReviewStrategy.ts";

// A turn that ends on its own without handing anything in has nearly always answered in text
// instead, so it gets one more turn, told so. Turns keep no session: it's a fresh turn, same tools.
const HAND_IN_AGAIN = "An earlier try at this review ended without calling submit_review, so nothing was kept. Finish by calling submit_review.";
// How much of what a reviewer last wrote a failed review keeps, so its problem says why.
const LAST_WORDS_CHARS = 300;

// Says what the reviewer last wrote, on one line, so a review that failed this way has a reason.
const handedInNothing = (said: string) => {
  const words = said.replace(/\s+/g, " ").trim();
  if (words === "") return "The reviewer ended twice without handing in a review.";
  return `The reviewer ended twice without handing in a review. It last wrote: ${words.length > LAST_WORDS_CHARS ? `${words.slice(0, LAST_WORDS_CHARS)}…` : words}`;
};

// What a review's turn read, and what it handed in, through runnerbox's own review tools.
export type Reading = { readonly opened: Set<string>; submitted: SubmittedReview | null };

// `open` gives the turn its tools for the head commit: an MCP endpoint and token, and the reading
// its tool calls fill in, for as long as the scope lasts.
type Deps<E> = {
  readonly runTurn: ProviderAdapter["Service"]["runTurn"];
  readonly open: (code: ReviewedCode) => Effect.Effect<{ readonly mcp: { readonly url: string; readonly token: string }; readonly reading: Reading }, E, Scope.Scope>;
};

// One Claude turn with the diff, the brief, the rule files, the issues and earlier findings in its message,
// tools that read the head commit, and `submit_review` to hand the review in; once more, told so,
// if it ends without handing one in.
export const claudeStrategy =
  <E>({ runTurn, open }: Deps<E>): ReviewStrategy<ReviewFailed | ProviderError | E> =>
  (material, hooks) =>
    Effect.gen(function* () {
      const { pull, diff, brief, ruleFiles, issues, earlier, rules, remembered, account } = material;
      const { mcp, reading } = yield* open(material.code);
      let costUsd: number | null = null;
      const systemPrompt = reviewSystemPrompt(rules, remembered, { brief: brief !== null && brief.files.length > 0, rules: ruleFiles !== null && ruleFiles.files.length > 0, earlier: earlier.length > 0, merged: pull.state === "merged", linked: material.code.linked.length > 0, issues: issues.length > 0 });
      const prompt = reviewPrompt(pull, diff, brief, ruleFiles, earlier, issues);
      // How the turn ended, and the last text it wrote.
      const turn = (message: string) => {
        let said = "";
        return runTurn({ systemPrompt, prompt: message, images: [], mcp, reproduce: false, propose: false, review: true, effort: null, account }).pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event._tag === "Done" && event.costUsd !== null) costUsd = (costUsd ?? 0) + event.costUsd;
              if (event._tag === "Text") said = event.text;
            }),
          ),
          Effect.exit,
          Effect.map((exit) => ({ exit, said })),
        );
      };
      const first = yield* turn(prompt);
      yield* hooks.asked;
      const last = reading.submitted !== null || Exit.isFailure(first.exit) ? first : yield* turn(`${prompt}\n\n${HAND_IN_AGAIN}`);
      // A review that was handed in is kept however the turn ended after it, such as out of steps on
      // its last call. Only a turn that handed nothing in fails, with its own reason when it has one.
      const submitted = reading.submitted;
      if (submitted === null) return yield* Exit.isFailure(last.exit) ? Effect.failCause(last.exit.cause) : new ReviewFailed({ why: handedInNothing(last.said) });
      return { ...submitted, costUsd, filesRead: reading.opened.size };
    });
