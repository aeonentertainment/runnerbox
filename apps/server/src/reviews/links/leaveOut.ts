import type { Review, ReviewFinding } from "@runnerbox/contracts";
import { findingKey } from "../openFindings.ts";

// What a finding left out reads as, in the server's words: it names no repository and no title.
const LEFT_OUT_TITLE = "Left out here";
const LEFT_OUT_BODY = "It rests on code that may not be shown on this pull request now. It's kept in RunnerBox.";

// A review as it may be posted while the linked repositories in `unshown` may not be: each finding
// marked with one of them is left out. An open one keeps its place and priority, with none of its
// words or code, so the count to fix never drops and the comment never reads as all clear. It keeps
// its path and lines only when the server read them at the reviewed commit (`code`), since the path
// is otherwise the reviewer's own text, which may name the linked code. A fixed, dismissed or carried
// one is dropped. Carried ones, a local review's, aren't in `findings`, so each counts in `left` too,
// unless an open one has its key. `postable` are the open findings that may still go on their lines.
export function leaveOut<R extends Pick<Review, "findings" | "carried" | "fixed" | "dismissed">>(review: R, unshown: ReadonlySet<number>) {
  if (unshown.size === 0) return { review, left: 0, postable: review.findings };
  const out = (finding: ReviewFinding) => (finding.linkedFrom ?? []).some((id) => unshown.has(id));
  const placeholder = ({ priority, path, startLine, endLine, commit, code }: ReviewFinding): ReviewFinding => ({
    priority,
    title: LEFT_OUT_TITLE,
    body: LEFT_OUT_BODY,
    rule: null,
    code: [],
    ...(code.length > 0 ? { path, startLine, endLine, ...(commit === undefined ? {} : { commit }) } : { path: "", startLine: 0, endLine: 0 }),
  });
  const kept = (list: ReadonlyArray<ReviewFinding> | undefined) => list?.filter((finding) => !out(finding));
  const [carried, fixed, dismissed] = [kept(review.carried), kept(review.fixed), kept(review.dismissed)];
  const open = new Set(review.findings.map(findingKey));
  return {
    review: {
      ...review,
      findings: review.findings.map((finding) => (out(finding) ? placeholder(finding) : finding)),
      ...(carried === undefined ? {} : { carried }),
      ...(fixed === undefined ? {} : { fixed }),
      ...(dismissed === undefined ? {} : { dismissed }),
    },
    left: [...review.findings, ...(review.carried ?? []).filter((finding) => !open.has(findingKey(finding))), ...(review.fixed ?? []), ...(review.dismissed ?? [])].filter(out).length,
    postable: review.findings.filter((finding) => !out(finding)),
  };
}

// The comment with a line saying how many were left out, when any were, above its footer: the last
// paragraph, so it's found from the end, past any excerpt that looks like it.
export function withLeftOut(comment: string, left: number) {
  const foot = comment.lastIndexOf("\n\n<sub>");
  if (left === 0) return comment;
  const line = `${left === 1 ? "1 finding is" : `${left} findings are`} left out here: what ${left === 1 ? "it rests" : "they rest"} on may not be shown on this pull request now.`;
  const at = foot === -1 ? comment.length : foot;
  return `${comment.slice(0, at)}\n\n${line}${comment.slice(at)}`;
}
