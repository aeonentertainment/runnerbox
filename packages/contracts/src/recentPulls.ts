import * as Schema from "effect/Schema";
import { RepoName } from "./history.ts";

// How active each repository was lately, asked once when the Repositories page is about to ask
// which to review. `opened` is how many pull requests were opened on it in the last 30 days when
// GitHub's results were read whole, "some" when they were cut short but it was among them, and
// null when it wasn't counted.
export const RecentPull = Schema.Struct({ repo: RepoName, opened: Schema.Union([Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), Schema.Literal("some"), Schema.Null]) });
export type RecentPull = typeof RecentPull.Type;
export const RecentPulls = Schema.Array(RecentPull);
export type RecentPulls = typeof RecentPulls.Type;

// No repository the App can see has review on: the page asks which to review, and the server only
// then counts recent pull requests. One rule for both, so they can't disagree over a stale name.
export const noneReviewed = (repos: ReadonlyArray<{ readonly review: boolean }>) => !repos.some(({ review }) => review);
