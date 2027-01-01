// The issues a pull request's description says it's part of, by number, in the order it names them:
// "Part of #12", "Related to #12", "Towards #12", "Refs #12", or the same before a link to an issue
// of its own repository. A bare "#12" is left alone: it's as often another pull request or a passing
// mention as the task. Nothing in code or an HTML comment counts, where a template's examples sit.
// Whether each number is an issue of this repository is GitHub's to say (pullIssues.ts).

const PHRASE = /\b(?:part of|related to|relates to|towards?|refs?)[ \t]*:?[ \t]+(?:#(\d{1,9})|https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d{1,9}))(?![\w/#-])/gi;
const UNREAD = /<!--[\s\S]*?(?:-->|$)|```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

// At most `max` numbers, none of them the pull request's own.
export function partOfIssues(description: string, repo: string, pull: number, max: number) {
  const found: number[] = [];
  for (const match of description.replace(UNREAD, " ").matchAll(PHRASE)) {
    const [, bare, linkedRepo, linked] = match;
    if (linkedRepo !== undefined && linkedRepo.toLowerCase() !== repo.toLowerCase()) continue;
    const number = Number(bare ?? linked);
    if (number >= 1 && number !== pull && !found.includes(number)) found.push(number);
    if (found.length === max) break;
  }
  return found;
}
