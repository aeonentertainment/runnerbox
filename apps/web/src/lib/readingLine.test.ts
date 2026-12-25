import assert from "node:assert/strict";
import { test } from "node:test";
import { readingLine, unreadLine } from "./readingLine.ts";

const NOW = Date.parse("2026-12-25T12:00:00Z");
type Fields = Partial<{ reading: boolean; added: number | null; readAt: string | null; readBackTo: string | null; complete: boolean; problem: string | null }>;
const repo = (name: string, fields: Fields = {}) => ({ repo: name, reading: false, added: null, writtenAt: null, readAt: null, readBackTo: null, complete: true, problem: null, ...fields });
const view = (repos: ReturnType<typeof repo>[], canRead = true) => ({ canRead, pausedUntil: null, repos });

test("a read under way is said first, with what it added, naming the repository only on a page about all of them", () => {
  const syncing = view([repo("owner/name", { reading: true, added: 120 }), repo("owner/other", { readAt: "2026-12-25T11:56:00Z" })]);
  assert.equal(readingLine(syncing, undefined, NOW), "Reading owner/name from GitHub, 120 jobs so far.");
  assert.equal(readingLine(syncing, "owner/name", NOW), "Reading from GitHub, 120 jobs so far.");
  assert.equal(readingLine(view([repo("owner/name", { reading: true })]), "owner/name", NOW), "Reading from GitHub.");
});

test("otherwise why the last read stopped, then how lately and how far back it was read in full", () => {
  assert.equal(readingLine(view([repo("owner/name", { problem: "GitHub said no." })]), "owner/name", NOW), "Couldn't read from GitHub: GitHub said no.");
  assert.equal(readingLine(view([repo("owner/name", { readAt: "2026-12-25T11:56:00Z" })]), undefined, NOW), "Read from GitHub 4m ago.");
  assert.match(readingLine(view([repo("owner/name", { readAt: "2026-12-25T11:56:00Z", readBackTo: "2026-12-23T08:00:00Z", complete: false })]), "owner/name", NOW) ?? "", /^Read from GitHub 4m ago, back to .+ only\.$/);
});

test("a server with nothing to read GitHub with says so, and with nothing to say the page has its own words", () => {
  assert.equal(readingLine(view([repo("owner/name", { readAt: "2026-12-25T11:56:00Z" })], false), "owner/name", NOW), "Read from GitHub 4m ago. No GitHub token to read it again.");
  assert.equal(readingLine(view([repo("owner/name")], false), "owner/name", NOW), "No GitHub token to read it with.");
  assert.equal(readingLine(view([repo("owner/name")]), undefined, NOW), null);
  assert.equal(readingLine(view([], false), undefined, NOW), null);
});

test("an all-clear waits for every repository to be read in full: while one is read, stopped, or short, the line says why", () => {
  assert.equal(unreadLine(view([repo("owner/name", { reading: true, added: 30 })]), undefined, NOW), "Reading owner/name from GitHub, 30 jobs so far.");
  assert.equal(unreadLine(view([repo("owner/name", { problem: "GitHub said no." })]), undefined, NOW), "Couldn't read owner/name from GitHub: GitHub said no.");
  assert.equal(unreadLine(view([repo("owner/name", { complete: false })]), undefined, NOW), "Job history isn't read from GitHub in full yet.");
  assert.equal(unreadLine(view([repo("owner/name", { readAt: "2026-12-25T11:56:00Z" })]), undefined, NOW), null);
});
