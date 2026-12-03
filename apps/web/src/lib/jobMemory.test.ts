import assert from "node:assert/strict";
import { test } from "node:test";
import { jobMemory } from "./jobMemory.ts";

test("a running job's memory is its own container's readings since it started", () => {
  const sample = (time: string, install: string, containers: { name: string; memMiB: number }[]) => ({ install, time, containers: containers.map((each) => ({ ...each, cpuPercent: 0 })) });
  const samples = [
    sample("2026-11-15T11:59:00Z", "example", [{ name: "example-linux-slot1", memMiB: 900 }]),
    sample("2026-11-15T12:01:00Z", "example", [{ name: "example-linux-slot1", memMiB: 300 }, { name: "example-linux-slot2", memMiB: 700 }]),
    sample("2026-11-15T12:02:00Z", "other", [{ name: "example-linux-slot1", memMiB: 800 }]),
    sample("2026-11-15T12:02:00Z", "example", [{ name: "example-linux-slot1", memMiB: 450 }]),
    { install: "example", time: "2026-11-15T12:03:00Z" },
  ];
  assert.deepEqual(jobMemory(samples, "example", { kind: "linux", slot: 1 }, Date.parse("2026-11-15T12:00:00Z")), [
    { offsetMs: 60_000, value: 300 },
    { offsetMs: 120_000, value: 450 },
  ]);
});
