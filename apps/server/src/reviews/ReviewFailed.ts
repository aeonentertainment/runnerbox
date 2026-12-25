import * as Schema from "effect/Schema";

// A review that ran and couldn't finish, with why, in words the owner reads.
export class ReviewFailed extends Schema.TaggedError<ReviewFailed>()("ReviewFailed", { why: Schema.String }) {}
