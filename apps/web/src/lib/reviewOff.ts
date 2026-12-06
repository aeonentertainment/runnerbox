import type { ReviewsView } from "@runnerbox/contracts";

type Machine = { readonly environmentId: string; readonly view: Pick<ReviewsView, "app" | "repos" | "canConfigure"> };

// What the Overview says about code review being off: nothing while any machine reviews a
// repository, or while none could (none is signed in to GitHub). `pick` is whether to link to the
// Repositories page, which acts on the active machine: only when that machine could review and
// this session may turn review on there.
export function reviewOff(machines: ReadonlyArray<Machine>, activeEnvironmentId: string | null) {
  const signedIn = machines.filter(({ view }) => view.app !== null);
  if (signedIn.length === 0 || signedIn.some(({ view }) => view.repos.some(({ review }) => review))) return null;
  const active = signedIn.find(({ environmentId }) => environmentId === activeEnvironmentId);
  return { pick: active?.view.canConfigure === true };
}
