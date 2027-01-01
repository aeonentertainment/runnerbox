import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { pageSignals } from "./pageSignals.ts";

const page = (id: number) => Object.assign(new EventEmitter(), { id });

test("a page's signal aborts when its document goes, another page's doesn't, and its next ask gets a live one", () => {
  for (const event of ["did-navigate", "render-process-gone", "destroyed"]) {
    const signalFor = pageSignals();
    const [one, two] = [page(1), page(2)];
    const first = signalFor(one);
    assert.equal(signalFor(one), first, "one signal while the document lasts");
    const other = signalFor(two);
    one.emit(event);
    assert.equal(first.aborted, true, event);
    assert.equal(other.aborted, false, event);
    assert.equal(signalFor(one).aborted, false, event);
  }
});
