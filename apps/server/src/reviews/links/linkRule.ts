// Who can see a repository on GitHub. "internal" is readable across an enterprise, which isn't
// everyone who can read a public one, so it's treated as private.
export type Visibility = "public" | "private" | "internal";

// Why a linked repository's code may not feed reviews of another, or null when it may. A review's
// findings are posted on the reviewed repository's pull requests, so its readers may come to see
// what the reviewer read in the linked one: a public one is always fine; one that isn't public is
// never linked from a public one; and between two that aren't public, only on the owner's word that
// everyone who can read the reviewed one may see what's in the linked one.
export function linkRefused(reviewed: { readonly repo: string; readonly visibility: Visibility }, linked: { readonly repo: string; readonly visibility: Visibility }, sameReaders: boolean): string | null {
  if (linked.visibility === "public") return null;
  if (reviewed.visibility === "public") return `${linked.repo} isn't public and ${reviewed.repo} is, so what a review reads in it could reach people who can't see it.`;
  return sameReaders ? null : `${linked.repo} and ${reviewed.repo} aren't public. Link it only once you confirm everyone who can read ${reviewed.repo} may see what's in ${linked.repo}.`;
}
