import { createHash } from "node:crypto";

// A pull request's base branch as reviews name it, and the status context that names it, so a
// commit reviewed into one base never answers the check a branch rule requires for another.
//
// The name must stay one per branch: two branches that read alike once cut or cleaned would share
// a context, and a review into one would pass the other. A branch name that is short printable
// ASCII without `~` is kept as it is. Any other is cut and cleaned for reading and ends in `~` and a
// hash of the whole name, so a hashed name is never a kept one, and two differ unless the hashes do.

const CONTEXT_PREFIX = "RunnerBox review / ";
// GitHub keeps contexts far longer; this keeps one readable in a branch rule's list.
const PLAIN_CHARS = 100;
const PLAIN = new RegExp(`^[\\x21-\\x7d]{1,${PLAIN_CHARS}}$`);
const KEPT_CHARS = 60;

export function baseName(ref: string): string {
  if (PLAIN.test(ref)) return ref;
  const readable = [...ref.replace(/[^\x21-\x7d]+/g, "-")].slice(0, KEPT_CHARS).join("");
  return `${readable}~${createHash("sha256").update(ref).digest("hex").slice(0, 24)}`;
}

// `base` is already a `baseName`.
export const statusContext = (base: string) => `${CONTEXT_PREFIX}${base}`;
