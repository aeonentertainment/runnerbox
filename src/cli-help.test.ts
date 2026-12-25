import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { COMMANDS, commandHelp, overview } from "./cli-help.ts";

const runnerbox = (...args: string[]) => spawnSync(process.execPath, ["src/main.ts", ...args], { encoding: "utf8" });

test("the overview names every command within a screen and 100 columns, and each command's help has its example", () => {
  const lines = overview().split("\n");
  assert.ok(lines.length <= 40, `${lines.length} lines`);
  for (const line of lines) assert.ok(line.length <= 100, line);
  for (const command of COMMANDS) {
    assert.ok(lines.some((line) => line.startsWith(`  ${command.name} `)), command.name);
    assert.match(commandHelp(command.name) ?? "", /runnerbox \S/);
  }
});

test("a mistyped command or option says which was likely meant, and exits 2", () => {
  const command = runnerbox("reprot");
  assert.equal(command.status, 2);
  assert.match(command.stderr, /^That isn't a runnerbox command\. Did you mean report\?/);
  assert.doesNotMatch(command.stderr, /reprot/);

  const option = runnerbox("report", "--sinse", "3d");
  assert.equal(option.status, 2);
  assert.match(option.stderr, /^There's no option --sinse\. Did you mean --since\?\nrunnerbox report --help/);
});
