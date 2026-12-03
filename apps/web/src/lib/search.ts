import { isRange, type Range } from "./range.ts";

// The URL's search params: the time range, the repo, the machine a page is narrowed to (absent for
// all of them), and the running job whose dialog is open, by GitHub's id. The router validates with
// this, and hooks parse with it too, since the router's own inferred types don't survive
// TypeScript 7's cycle check.
export type RootSearch = { range?: Range; repo?: string; machine?: string; job?: number };

export const parseSearch = (search: Record<string, unknown>): RootSearch => ({
  ...(isRange(search.range) ? { range: search.range } : {}),
  ...(typeof search.repo === "string" ? { repo: search.repo } : {}),
  ...(typeof search.machine === "string" ? { machine: search.machine } : {}),
  ...(typeof search.job === "number" && Number.isSafeInteger(search.job) ? { job: search.job } : {}),
});
