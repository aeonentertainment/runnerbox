import { useState } from "react";

// Where a switch was flipped: the list, or the open repository beside or instead of it.
export type SwitchPlace = "list" | "detail";
export type SwitchKind = "review" | "post";

type Refusal = { readonly kind: SwitchKind; readonly place: SwitchPlace; readonly message: string };

const words = (cause: unknown) => (cause instanceof Error ? cause.message : "That didn't work.");

// The Repositories page's switch requests. A switch waiting on the server takes no second request
// until it answers. A refusal belongs to its repository and shows beside the switch that was
// flipped, until that repository's next change succeeds or `clear` (the person opens another one).
export function useRepoChanges() {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [refusals, setRefusals] = useState<ReadonlyMap<string, Refusal>>(new Map());
  const without = <V>(map: ReadonlyMap<string, V>, repo: string) => new Map([...map].filter(([key]) => key !== repo));
  const keyOf = (kind: SwitchKind, repo: string) => `${kind} ${repo}`;
  const change = (kind: SwitchKind, repo: string, place: SwitchPlace, work: () => Promise<void>) => {
    const key = keyOf(kind, repo);
    if (pending.has(key)) return;
    setPending((was) => new Set([...was, key]));
    work()
      .then(
        () => setRefusals((was) => without(was, repo)),
        (cause: unknown) => setRefusals((was) => new Map([...was, [repo, { kind, place, message: words(cause) }]])),
      )
      .finally(() => setPending((was) => new Set([...was].filter((each) => each !== key))));
  };
  return {
    change,
    pending: (kind: SwitchKind, repo: string) => pending.has(keyOf(kind, repo)),
    refusal: (kind: SwitchKind, repo: string, place: SwitchPlace) => {
      const refusal = refusals.get(repo);
      return refusal?.kind === kind && refusal.place === place ? refusal.message : null;
    },
    clear: () => setRefusals(new Map()),
  };
}
