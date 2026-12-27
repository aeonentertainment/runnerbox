// Whether a comment on a pull request asks for a review: its whole text is `runnerbox review`, or
// `@<the App's slug> review`, in any case and spacing. A plain word pings nobody, so it works whoever
// posts reviews, and only a whole comment counts, so quoting the command in a sentence asks nothing.
export function asksForReview(body: string, slug: string | null) {
  const said = body.trim().replace(/\s+/g, " ").toLowerCase();
  return said === "runnerbox review" || (slug !== null && said === `@${slug.toLowerCase()} review`);
}
