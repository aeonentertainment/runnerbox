import assert from "node:assert/strict";
import { test } from "node:test";
import { poolSlots } from "./quiet-hours.ts";

const at = (clock: string) => new Date(`2026-11-30T${clock}:00`).getTime();

test("quiet hours lower the pool inside the window, in local time, including one past midnight", () => {
  const office = poolSlots(10, { from: "09:00", to: "18:00", slots: 4 });
  assert.deepEqual(["08:59", "09:00", "17:59", "18:00"].map((clock) => office(at(clock))), [10, 4, 4, 10]);
  const night = poolSlots(10, { from: "22:00", to: "06:00", slots: 2 });
  assert.deepEqual(["21:59", "23:30", "05:59", "06:00"].map((clock) => night(at(clock))), [10, 2, 2, 10]);
  assert.equal(poolSlots(10)(at("12:00")), 10);
  assert.equal(poolSlots(3, { from: "09:00", to: "18:00", slots: 8 })(at("12:00")), 3);
});
