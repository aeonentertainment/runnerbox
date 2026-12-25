import { cents, dollars, rangeWords } from "./words.ts";

type Props = {
  readonly usd: number | null;
  readonly pricesReadOn: string | null;
  readonly days: number;
  // What reviews spent on the owner's Claude account over the same days, or null with none.
  readonly reviewUsd: number | null;
};

// The page's one large figure: what GitHub would have charged for the time jobs ran on the
// owner's machines. It's an estimate at prices read on a date, and says so under it. It prices the
// time the runners recorded, which can differ from job history's hours below and on Overview, so
// it names no hours of its own.
export function Savings({ usd, pricesReadOn, days, reviewUsd }: Props) {
  const readOn = pricesReadOn ? new Date(`${pricesReadOn}T12:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null;
  // Nothing this machine's runners recorded to price, as when it's viewed from another computer:
  // the facts under it still say where the time went.
  if (usd === null) return null;
  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
      <b className="text-6xl leading-none font-semibold">{dollars(usd)}</b>
      <div className="flex max-w-xl flex-col gap-0.5 pb-0.5">
        <span>
          GitHub would have charged about {dollars(usd)} for the jobs your runners ran in {rangeWords(days)}.
          {reviewUsd !== null ? ` Reviews cost ${cents(reviewUsd)} on your Claude account.` : ""}
        </span>
        <span className="text-muted-foreground">An estimate at GitHub's prices on {readOn ?? "a recent date"}.</span>
      </div>
    </div>
  );
}
