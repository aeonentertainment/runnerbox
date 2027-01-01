import type { ReviewLinks } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { capabilitiesAtom, connectedAtom } from "./connections.ts";

type RepoKey = { readonly environmentId: string; readonly repo: string };

// The repositories one repository's reviewer also reads, asked when its page opens; changing them
// answers with the links as the server now keeps them, which is written here.
const askedAtom = Atom.family(({ environmentId, repo }: RepoKey) =>
  Atom.make((get) => {
    const connection = get(connectedAtom(environmentId));
    return connection === null || !get(capabilitiesAtom(environmentId)).reviewLinks ? Effect.never : connection.client["reviews.links"]({ repo });
  }).pipe(Atom.setIdleTTL("5 minutes")),
);

export const reviewLinksAtom = Atom.family((key: RepoKey) =>
  Atom.writable(
    (get) => get(askedAtom(key)),
    (ctx, links: ReviewLinks) => ctx.setSelf(AsyncResult.success(links)),
    (refresh) => refresh(askedAtom(key)),
  ).pipe(Atom.setIdleTTL("5 minutes")),
);
