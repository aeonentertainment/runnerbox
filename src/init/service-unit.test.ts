import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { dropIn, UNIT_TEMPLATE } from "./service-unit.ts";

test("the template init writes is deploy/runnerbox@.service exactly", async () => {
  assert.equal(UNIT_TEMPLATE, await readFile(new URL("../../deploy/runnerbox@.service", import.meta.url), "utf8"));
});

test("the drop-in quotes paths as systemd reads them, spaces, quotes and % included", () => {
  const text = dropIn({ node: "/home/you/.nvm/versions/node/v24/bin/node", file: '/home/you/run "box"/100%/runnerbox.js' }, "/home/you/.config/runnerbox/runnerbox.json");
  assert.match(text, /^ExecStart=$/m, "the template's ExecStart is cleared first");
  assert.match(text, /^ExecStart="\/home\/you\/\.nvm\/versions\/node\/v24\/bin\/node" "\/home\/you\/run \\"box\\"\/100%%\/runnerbox\.js" "up" "--config" "\/home\/you\/\.config\/runnerbox\/runnerbox\.json"$/m);
  assert.match(text, /^WorkingDirectory=\/home\/you\/run "box"\/100%%$/m);
});
