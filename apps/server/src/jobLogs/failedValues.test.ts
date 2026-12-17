import assert from "node:assert/strict";
import { test } from "node:test";
import { failedValues } from "./failedValues.ts";

const read = (text: string) => failedValues({ cut: false, sections: [{ title: "Run tests", failed: true, lines: text.split("\n").map((line) => ({ text: line })) }] });
const HALF_UP = { test: "rounds half up", expected: "19.13", received: "19.12" };

// Each is what that runner printed for one failing test.
test("what a test expected and got is read as node:test, Vitest and Jest print it", () => {
  assert.deepEqual(read("✖ rounds half up (0.55ms)\nℹ fail 1\n\n✖ failing tests:\n\ntest at n.test.mjs:2:1\n✖ rounds half up (0.55ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n  19.12 !== 19.13\n\n      at Test.run (node:internal/test_runner/test:1432:25) {\n    code: 'ERR_ASSERTION',\n    actual: 19.12,\n    expected: 19.13,\n    operator: 'strictEqual',\n  }"), HALF_UP);
  assert.deepEqual(read("   × rounds half up 3ms\n\n FAIL  v.test.ts > totals > rounds half up\nAssertionError: expected 19.12 to be 19.13 // Object.is equality\n\n- Expected\n+ Received"), HALF_UP);
  assert.deepEqual(read("FAIL ./j.spec.cjs\n  ● totals › rounds half up\n\n    expect(received).toBe(expected) // Object.is equality\n\n    Expected: 19.13\n    Received: 19.12"), HALF_UP);
});

test("nothing is said where the log doesn't say which value was expected, or of no test", () => {
  assert.equal(read("test tests::half_up ... FAILED\nassertion `left == right` failed\n  left: 19.12\n right: 19.13"), null);
  assert.equal(read("E       assert 19.12 == 19.13\nFAILED test_p.py::test_half - assert 19.12 == 19.13"), null);
  assert.equal(read("Expected: a token\nReceived: none"), null);
  assert.equal(read(`● prints the page\n    Expected: ${"x".repeat(121)}\n    Received: y`), null);
});
