import type { ReviewLink, ReviewLinkAsk } from "@runnerbox/contracts";

// `reviews.setLinks` puts a repository's links in place whole, so each change is made to the links
// as the server has them just before it, never to what a page last showed: a link another session
// removed meanwhile isn't put back. Each kept link is asked for as the server kept it, its tick
// included, so the server checks it again as it is.
const asked = (links: ReadonlyArray<ReviewLink>): ReadonlyArray<ReviewLinkAsk> => links.map(({ repo, note, sameReaders }) => ({ repo, note, sameReaders }));
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// Linking a name already linked replaces that link, with its new note and tick.
export const withLink = (links: ReadonlyArray<ReviewLink>, ask: ReviewLinkAsk) => [...asked(links.filter((link) => !sameName(link.repo, ask.repo))), ask];

// By GitHub's ID, which a rename since the page was read doesn't change.
export const withoutLink = (links: ReadonlyArray<ReviewLink>, id: number) => asked(links.filter((link) => link.id !== id));
