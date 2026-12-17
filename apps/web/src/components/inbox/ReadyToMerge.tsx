import { usePullRequestsEverywhere } from "../../hooks/usePullRequestsEverywhere.ts";
import { standingOf } from "../../lib/pullStanding.ts";
import { PullRow } from "../pulls/PullRow.tsx";

// The open pull requests whose review and checks are clean, under what needs the owner: good news
// that still takes a press.
export function ReadyToMerge() {
  const ready = usePullRequestsEverywhere().pulls.filter(({ pull }) => !pull.draft && standingOf(pull) === "safe");
  if (ready.length === 0) return null;
  return (
    <section className="px-2 pb-4">
      <h2 className="px-2.5 pb-1.5 font-semibold text-[15px]">Ready to merge</h2>
      <ul className="flex flex-col gap-0.5">
        {ready.map(({ pull }) => (
          <PullRow key={`${pull.repo}#${pull.number}`} pull={pull} active={false} />
        ))}
      </ul>
    </section>
  );
}
