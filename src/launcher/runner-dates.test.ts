import assert from "node:assert/strict";
import { test } from "node:test";
import { runnerDates } from "./runner-dates.ts";

test("each runner version is asked once a day for each scope, kinds sharing it share the answer, and a failure is asked again", async () => {
  let now = 0;
  const asked: string[] = [];
  const ends: string[] = [];
  let failing = true;
  const check = runnerDates({
    slotState: { runnerVersion: () => "2.338.0", runnerEnd: (kind, end) => void ends.push(`${kind} ${end.endsAt} ${end.checkedAt}`), newestRunner: () => {} },
    kinds: [{ name: "linux" }, { name: "light" }, { name: "other", org: "example-org" }],
    registrarAt: (index) => ({
      runnerEnd: async (version) => {
        asked.push(`${index} ${version}`);
        if (index === 2 && failing) throw new Error("GitHub returned 502");
        return "2027-01-04T16:53:28Z";
      },
    }),
    latest: async () => null,
    now: () => now,
  });
  await check();
  assert.deepEqual(asked, ["0 2.338.0", "2 2.338.0"]);
  assert.deepEqual(ends, ["linux 2027-01-04T16:53:28Z 1970-01-01T00:00:00.000Z", "light 2027-01-04T16:53:28Z 1970-01-01T00:00:00.000Z"]);
  failing = false;
  now = 10 * 60_000;
  await check();
  assert.deepEqual(asked, ["0 2.338.0", "2 2.338.0", "2 2.338.0"], "only the one that failed is asked again before a day passes");
  assert.ok(ends.includes("linux 2027-01-04T16:53:28Z 1970-01-01T00:00:00.000Z") && !ends.some((each) => each.startsWith("linux") && each.endsWith("00:10:00.000Z")), "an answer held over keeps when it was asked");
});
