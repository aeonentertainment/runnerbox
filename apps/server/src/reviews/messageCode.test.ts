import assert from "node:assert/strict";
import { test } from "node:test";
import { messageCode } from "./messageCode.ts";

test("a message's code is drawn again while the text holds it", () => {
  const draws = ["0123456789abcdef", "fedcba9876543210"];
  assert.equal(
    messageCode("a diff holding 0123456789abcdef", () => draws.shift() ?? ""),
    "fedcba9876543210",
  );
});

test("each message gets its own code, 64 bits as lowercase hex", () => {
  const [first, second] = [messageCode(""), messageCode("")];
  assert.match(first, /^[0-9a-f]{16}$/);
  assert.notEqual(first, second);
});
