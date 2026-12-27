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
export const ReviewLinks = Schema.Struct({ repo: RepoName, links: Schema.Array(ReviewLink) });
export type ReviewLinks = typeof ReviewLinks.Type;

// What one review read of a linked repository, and one it couldn't, with why, kept with the review for the owner.
export const LinkedRead = Schema.Struct({ repo: RepoName, commit: Schema.String });
export const LinkedSkipped = Schema.Struct({ repo: RepoName, why: Schema.String.check(Schema.isMaxLength(300)) });
