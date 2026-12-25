import type { MemoryRuleFrom, RepoMemory } from "@runnerbox/contracts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { runtime } from "../runtime.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { reviewMemoryAtom } from "../state/reviewMemory.ts";

// A machine's rules for each repository's reviewer, and adding or removing one.
export function useReviewMemory(environmentId: string) {
  const memory = Option.getOrNull(AsyncResult.value(useAtomValue(reviewMemoryAtom(environmentId))));
  const show = useAtomSet(reviewMemoryAtom(environmentId));
  const capabilities = useAtomValue(capabilitiesAtom(environmentId));
  const kept = (memory: ReadonlyArray<RepoMemory>) => {
    show(memory);
    return memory;
  };
  return {
    available: capabilities.reviewMemory,
    canReword: capabilities.reviewReword,
    memory,
    // `from` is the pull request a rule is kept from by "Not a problem".
    // Each answers with every repository's rules as they now are.
    remember: (repo: string, text: string, from?: MemoryRuleFrom) => runtime.run(environmentId, (client) => client["reviews.remember"]({ repo, text, ...(from === undefined ? {} : { from }) })).then(kept),
    forget: (repo: string, id: string) => runtime.run(environmentId, (client) => client["reviews.forget"]({ repo, id })).then(kept),
    reword: (repo: string, id: string, text: string) => runtime.run(environmentId, (client) => client["reviews.reword"]({ repo, id, text })).then(kept),
  };
}
