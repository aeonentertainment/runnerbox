import assert from "node:assert/strict";
import { test } from "node:test";
import { runnerboxFile } from "./MachineSetup.ts";

test("a supervised server names the supervisor's runnerbox.js, not the download it started from", () => {
  const argv = ["/usr/bin/node", "/home/example/.runnerbox-update/1.2.3.js", "serve"];
  assert.equal(runnerboxFile({ protocol: 1, file: "/home/example/runnerbox.js", role: "active" }, argv), "/home/example/runnerbox.js");
  assert.equal(runnerboxFile(null, ["/usr/bin/node", "/home/example/runnerbox/src/main.ts", "serve"]), "/home/example/runnerbox/src/main.ts");
});
