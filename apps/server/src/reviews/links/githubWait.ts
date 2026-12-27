// When a comment waiting on GitHub's answer about a linked repository is tried again: on every pass
// for its first half hour, so one that waited out a short outage goes out soon after, then once an
// hour, since a lasting 403 reads as no answer too. A change to the repository's links, such as
// unlinking, or a newer review, tries it at once and starts the count again.
export const EVERY_PASS_MS = 30 * 60_000;
export const HOURLY_MS = 60 * 60_000;

// The tries so far: since when, the last, for which review, under which links.
export type Tried = { readonly review: string; readonly links: string; readonly since: number; readonly at: number };

const same = (tried: Tried | undefined, review: string, links: string): tried is Tried => tried !== undefined && tried.review === review && tried.links === links;

export const dueNow = (tried: Tried | undefined, review: string, links: string, now: number) => !same(tried, review, links) || now - tried.since < EVERY_PASS_MS || now - tried.at >= HOURLY_MS;

export const afterTry = (tried: Tried | undefined, review: string, links: string, now: number): Tried => ({ review, links, since: same(tried, review, links) ? tried.since : now, at: now });
