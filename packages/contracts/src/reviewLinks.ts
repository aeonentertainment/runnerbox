import * as Schema from "effect/Schema";
import { RepoName } from "./history.ts";

// Other repositories the owner lets a repository's reviewer also read, such as a service's shared
// library, each read at its default branch's head through the server's GitHub sign-in. A link is to
// the repository GitHub gave that name when it was made, kept by its numeric `id`, so a later rename
// or a name taken over by someone else never points it elsewhere. `note` says what it is, for the
// reviewer. `sameReaders` is the owner's word that everyone who can read the reviewed repository may
// see what's in this one, which a private one linked from a private one needs.
export const MAX_REVIEW_LINKS = 10;
export const ReviewLinkNote = Schema.String.check(Schema.isMaxLength(200));
export const ReviewLink = Schema.Struct({ repo: RepoName, id: Schema.Int, note: ReviewLinkNote, sameReaders: Schema.Boolean });
export type ReviewLink = typeof ReviewLink.Type;
// A link as the owner asks for it, before the server looks the repository up.
export const ReviewLinkAsk = Schema.Struct({ repo: RepoName, note: ReviewLinkNote, sameReaders: Schema.Boolean });
export type ReviewLinkAsk = typeof ReviewLinkAsk.Type;
// `reviewedId` is the reviewed repository's own GitHub ID when its links were set: a repository later
// given the same name isn't this one, so its reviews get none of them. Missing from a file written
// before IDs were kept, which then has no links that count.
export const ReviewLinks = Schema.Struct({ repo: RepoName, reviewedId: Schema.optionalKey(Schema.Int), links: Schema.Array(ReviewLink) });
export type ReviewLinks = typeof ReviewLinks.Type;

// What one review read of a linked repository, and one it couldn't, with why, kept with the review for
// the owner. `id` is the repository's GitHub ID, and `public` whether it was public when read: what a
// review read in one that wasn't may be posted only while the rule still holds (ReviewLinks.allowedNow).
export const LinkedRead = Schema.Struct({ repo: RepoName, commit: Schema.String, id: Schema.optionalKey(Schema.Int), public: Schema.optionalKey(Schema.Boolean) });
export const LinkedSkipped = Schema.Struct({ repo: RepoName, why: Schema.String.check(Schema.isMaxLength(300)) });
