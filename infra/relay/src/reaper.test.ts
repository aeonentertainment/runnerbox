import assert from "node:assert/strict";
import { test } from "node:test";
import { sweepIdleTunnels } from "./reaper.ts";
import type { TunnelStatus } from "./tunnels.ts";

const NOW = Date.parse("2026-12-01T00:00:00Z");
const SLOT_MS = 5 * 60_000;
const idle = (index: number, status: "down" | "inactive"): TunnelStatus => ({
  id: `${status}-${index}`,
  name: `rbx-${index.toString(16).padStart(16, "0")}`,
  status,
  createdAt: new Date(NOW - 2 * 60 * 60_000).toISOString(),
  connsInactiveAt: status === "down" ? new Date(NOW - 60 * 60_000).toISOString() : null,
});

// A Cloudflare that pages its tunnels as the real one does, recording each page asked for, and a
// store that knows none of them, so a dry run only counts what it found.
const sweep = (down: number, inactive: number, now: number) => {
  const listed = { down: Array.from({ length: down }, (_, index) => idle(index, "down")), inactive: Array.from({ length: inactive }, (_, index) => idle(down + index, "inactive")) };
  const pages: string[] = [];
  const run = sweepIdleTunnels({
    store: { allocationByTunnel: async () => null, allocationByHostname: async () => null, claimTunnelRelease: async () => false, restoreTunnel: async () => ({ meta: { changes: 0 } }) },
    tunnels: {
      list: async ({ status, page, perPage }) => {
        pages.push(`${status} ${page}`);
        return { tunnels: listed[status].slice((page - 1) * perPage, page * perPage), totalCount: listed[status].length };
      },
      get: async () => null,
      release: async () => {},
    },
    mode: "dry-run",
    tunnelBaseDomain: "tunnels.example.com",
    now: () => now,
  });
  return run.then((result) => ({ result, pages }));
};

test("a thousand down tunnels leave listing room for the inactive ones, and the sweep says it was cut short", async () => {
  const { result, pages } = await sweep(1_000, 3, NOW);
  assert.ok(pages.includes("inactive 1"));
  assert.equal(result.skippedOrphan - 500, 3, "half the listing for each status, and all three inactive found");
  assert.equal(result.truncated, true);
});

test("successive sweeps list different pages, so every down tunnel is looked at in turn", async () => {
  const seen = new Set<string>();
  for (let slot = 0; slot < 3; slot++) for (const page of (await sweep(1_000, 1, NOW + slot * SLOT_MS)).pages) seen.add(page);
  assert.deepEqual([...seen].filter((page) => page.startsWith("down")).toSorted(), Array.from({ length: 10 }, (_, index) => `down ${index + 1}`).toSorted());
});

test("a sweep that lists everything isn't reported as cut short", async () => {
  const { result } = await sweep(250, 3, NOW);
  assert.deepEqual([result.skippedOrphan, result.truncated], [253, false]);
});
