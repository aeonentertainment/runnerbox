import { dollars, hours, rangeWords } from "./words.ts";

type Props = {
  readonly githubMs: number;
  // GitHub's price for the part of that time its price table covers, and the time it doesn't.
  readonly pricedUsd: number | null;
  readonly unpricedMs: number;
  readonly days: number;
};

// The page's lead for someone with no machine of their own: what their CI ran on GitHub's runners,
// and what that would cost at GitHub's prices. Job history doesn't say whether the repository is
// public, where standard runners are free, so the price is said as one for a private repository.
export function YourCi({ githubMs, pricedUsd, unpricedMs, days }: Props) {
  if (githubMs === 0) return <p className="text-muted-foreground">No jobs ran on GitHub's runners in {rangeWords(days)}.</p>;
  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
      <b className="text-6xl leading-none font-semibold">{hours(githubMs)}</b>
      <div className="flex max-w-xl flex-col gap-0.5 pb-0.5">
        <span>Your CI ran {hours(githubMs)} on GitHub's runners in {rangeWords(days)}.</span>
        {pricedUsd !== null && pricedUsd > 0 ? (
          <span className="text-muted-foreground">
            About {dollars(pricedUsd)} at GitHub's prices if the repository is private. Public ones run free on standard runners.
            {unpricedMs > 0 ? ` ${hours(unpricedMs)} on Windows, ARM or larger runners isn't priced.` : ""}
          </span>
        ) : null}
      </div>
    </div>
  );
}
