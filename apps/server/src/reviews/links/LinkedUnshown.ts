import * as Data from "effect/Data";

// A post stopped just before a write, because what the review read in a linked repository that isn't
// public may not reach this pull request's readers now (ReviewLinks.allowedNow). `why` is a fixed phrase.
export class LinkedUnshown extends Data.TaggedError("LinkedUnshown")<{ readonly why: string }> {}
