// The issues a pull request's description says it's part of, by number, in the order it names them:
// "Part of #12", "Related to #12", "Towards #12", "Refs #12", or the same before a link to an issue
// of its own repository, but never "not part of #12" or "isn't part of #12". A bare "#12" is left
// alone: it's as often another pull request or a passing mention as the task. Nothing in code or an
// HTML comment counts, where a template's examples sit: fenced, indented, in backticks, or in <code>
// or <pre>. Whether each number is an issue of this repository is GitHub's to say (pullIssues.ts).

const PHRASE = /(?<!(?:\bnot|n['’]t)[ \t]+)\b(?:part of|related to|relates to|towards?|refs?)[ \t]*:?[ \t]+(?:#(\d{1,9})|https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d{1,9}))(?![\w/#-])/gi;
// In this order: a fence runs to a closing fence of its own character at least as long, or to the
// end; a code span to the next run of as many backticks.
const UNREAD = [
  /<!--[\s\S]*?(?:-->|$(?![\s\S]))/g,
  /^ {0,3}((`|~)\2{2,})[^\n]*(?:\n[\s\S]*?\n {0,3}\1\2*[ \t]*(?=\n|$(?![\s\S]))|[\s\S]*)/gm,
  /<(code|pre)\b[^>]*>[\s\S]*?(?:<\/\1>|$(?![\s\S]))/gi,
  /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g,
  // A list item indented under another is text.
  /^(?: {4}|\t)(?![ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]).*$/gm,
];

// At most `max` numbers, none of them the pull request's own.
export function partOfIssues(description: string, repo: string, pull: number, max: number) {
  const found: number[] = [];
  for (const match of UNREAD.reduce((text, code) => text.replace(code, " "), description).matchAll(PHRASE)) {
    const [, bare, linkedRepo, linked] = match;
    if (linkedRepo !== undefined && linkedRepo.toLowerCase() !== repo.toLowerCase()) continue;
    const number = Number(bare ?? linked);
    if (number >= 1 && number !== pull && !found.includes(number)) found.push(number);
    if (found.length === max) break;
  }
  return found;
}
