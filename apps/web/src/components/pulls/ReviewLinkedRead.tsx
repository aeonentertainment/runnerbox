import type { Review } from "@runnerbox/contracts";
import { Fragment } from "react";

const Name = ({ repo }: { repo: string }) => <span className="break-all font-mono text-foreground">{repo}</span>;

// What a finished review read of the repositories linked to its own, for the owner in the app and
// never posted: each it opened, at the commit it read, and each it wasn't given, in the server's
// fixed words for why. One it was given but never opened isn't recorded, so it isn't named.
export function ReviewLinkedRead({ review }: { review: Review }) {
  const read = review.linked ?? [];
  const skipped = review.linkedSkipped ?? [];
  if (read.length === 0 && skipped.length === 0) return null;
  return (
    <p className="max-w-[72ch] text-muted-foreground text-xs">
      {read.length > 0 ? (
        <>
          Also read{" "}
          {read.map((each, index) => (
            <Fragment key={each.repo}>
              {index === 0 ? "" : index === read.length - 1 ? " and " : ", "}
              <Name repo={each.repo} /> at <span className="font-mono">{each.commit.slice(0, 7)}</span>
            </Fragment>
          ))}
          .
        </>
      ) : null}
      {skipped.map((each, index) => (
        <Fragment key={each.repo}>
          {read.length > 0 || index > 0 ? " " : ""}
          Not given <Name repo={each.repo} />. {each.why}
        </Fragment>
      ))}
    </p>
  );
}
