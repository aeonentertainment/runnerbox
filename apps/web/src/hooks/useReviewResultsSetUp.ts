import { useAtomValue } from "@effect/atom-react";
import { reviewedRead, reviewsRead, setUpFrom } from "../lib/setUp.ts";
import { reviewResultsAnswersAtom } from "../state/setUpAnswers.ts";
import { useActiveEnvironment } from "./useEnvironment.ts";
import { useRange } from "./useRange.ts";

// Whether Review results has anything to show on the active machine over the URL's range: "no"
// only when its answer has no repository with reviews on and none finished in the range.
export function useReviewResultsSetUp(waitedOut: boolean) {
  const environmentId = useActiveEnvironment().environment?.environmentId ?? "";
  const { days } = useRange();
  const { reviews, finished } = useAtomValue(reviewResultsAnswersAtom({ environmentId, days }));
  const on = setUpFrom(reviews, reviewsRead, waitedOut);
  return on !== "no" || finished === null ? on : setUpFrom(finished, reviewedRead, waitedOut);
}
