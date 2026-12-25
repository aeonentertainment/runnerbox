import type { CiSummary } from "@runnerbox/contracts";
import { dollars, hours, rangeWords } from "./words.ts";

// The page's lead for someone with no machine of their own: what their CI ran, and on GitHub's
// runners what that would cost at GitHub's prices. A public repository runs free on standard
// runners; until a read has said which it is, the price is said as one for a private repository.
export function YourCi({ summary, days }: { summary: CiSummary; days: number }) {
  const { totalMs, githubMs, githubPricedUsd, githubUnpricedMs, isPrivate } = summary;
  if (totalMs === 0) return <p className="text-muted-foreground">No jobs ran in {rangeWords(days)}.</p>;
  const unpriced = githubUnpricedMs > 0 ? ` ${hours(githubUnpricedMs)} on runners GitHub's price table here doesn't list isn't priced.` : "";
  const price =
    githubMs === 0
      ? null
      : isPrivate === false
        ? "Free, since the repository is public: GitHub doesn't charge for standard runners there."
        : githubPricedUsd === null
          ? "None of GitHub's runners it used are in the price table here, so it isn't priced."
          : `About ${dollars(githubPricedUsd)} at GitHub's prices${isPrivate ? "." : " if the repository is private. Public ones run free on standard runners."}${unpriced}`;
  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
      <b className="text-6xl leading-none font-semibold">{hours(totalMs)}</b>
      <div className="flex max-w-xl flex-col gap-0.5 pb-0.5">
        <span>
          Your CI ran {hours(totalMs)} in {rangeWords(days)}
          {githubMs === totalMs ? " on GitHub's runners" : githubMs > 0 ? `, ${hours(githubMs)} of it on GitHub's runners` : ""}.
        </span>
        {price ? <span className="text-muted-foreground">{price}</span> : null}
      </div>
    </div>
  );
}
