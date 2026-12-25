import type { DayTotals } from "@runnerbox/contracts";
import type { SetUp } from "./setUp.ts";

// Which of Overview's parts have anything to show. A part is left out, rather than shown as zeros,
// while nothing it counts happened in the window and every machine says it isn't set up: runners for
// "On your machines" and Runners now, reviews turned on for the review totals, Pull requests now
// and the review charts. Zero this week with something the week before, set up and quiet, or not
// known (setUpFrom), still shows.
export function overviewParts(window: ReadonlyArray<DayTotals>, setUp: { readonly runners: SetUp; readonly reviews: SetUp }) {
  return {
    ownMachines: setUp.runners !== "no" || window.some((day) => day.ownMachinesMs > 0),
    reviews: setUp.reviews !== "no" || window.some((day) => day.reviews > 0 || day.reviewCostUsd > 0),
  };
}
