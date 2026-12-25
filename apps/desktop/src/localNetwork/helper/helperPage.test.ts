import assert from "node:assert/strict";
import { test } from "node:test";
import { HELPER_CLOSE_URL, helperPage } from "./helperPage.ts";

test("the helper's page loads nothing, runs nothing, shows an icon only as a PNG data URL, and offers + only where the list has one", () => {
  const page = helperPage("data:image/png;base64,iVBORw0KGgo=", true);
  assert.match(page, /default-src 'none'/);
  assert.doesNotMatch(page, /<script/i);
  assert.match(page, /<img src="data:image\/png;base64,iVBORw0KGgo="/);
  assert.match(page, new RegExp(`href="${HELPER_CLOSE_URL}"`));
  assert.doesNotMatch(helperPage('data:image/png;base64,x" onerror="y', true), /<img/);
  assert.doesNotMatch(helperPage(null, false), /<img/);
  assert.match(page, /Add it with \+/);
  assert.doesNotMatch(helperPage(null, false), /Add it with/);
});
