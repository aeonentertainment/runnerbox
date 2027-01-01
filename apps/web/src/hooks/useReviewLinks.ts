import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ReviewLink, ReviewLinkAsk, ReviewLinks } from "@runnerbox/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { withLink, withoutLink } from "../lib/reviewLinkChange.ts";
import { runtime } from "../runtime.ts";
import { capabilitiesAtom } from "../state/connections.ts";
import { reviewLinksAtom } from "../state/reviewLinks.ts";

// One repository's linked repositories, why reading them failed if it did, and linking or
// removing one. Each change reads the links again first and changes those (reviewLinkChange.ts),
// then shows what the server answers. `available` is false on a server older than links.
export function useReviewLinks(environmentId: string, repo: string) {
  const key = { environmentId, repo };
  const kept = useAtomValue(reviewLinksAtom(key));
  const show = useAtomSet(reviewLinksAtom(key));
  const askAgain = useAtomRefresh(reviewLinksAtom(key));
  const available = useAtomValue(capabilitiesAtom(environmentId)).reviewLinks;
  const change = (next: (links: ReadonlyArray<ReviewLink>) => ReadonlyArray<ReviewLinkAsk>) =>
    runtime
      .run(environmentId, (client) => client["reviews.links"]({ repo }).pipe(Effect.flatMap((now) => client["reviews.setLinks"]({ repo, links: next(now.links) }))))
      .then((links: ReviewLinks) => {
        show(links);
        return links;
      });
  return {
    available,
    links: Option.getOrNull(AsyncResult.value(kept)),
    error: AsyncResult.isFailure(kept) ? Cause.squash(kept.cause) : null,
    askAgain,
    link: (ask: ReviewLinkAsk) => change((links) => withLink(links, ask)),
    remove: (id: number) => change((links) => withoutLink(links, id)),
  };
}
