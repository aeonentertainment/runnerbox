import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { test } from "node:test";
import { browse, browseCommand } from "./browser.ts";

// A stand-in for the OS browser: a node process that prints the given lines, then waits to be
// stopped, or with `exits` ends at once.
const standIn = (lines: ReadonlyArray<string>, exits = false) => {
  const started: ChildProcess[] = [];
  const run = () => {
    const script = `process.stdout.write(${JSON.stringify(lines.map((line) => `${line}\n`).join(""))}, () => ${exits ? "process.exit(1)" : "setInterval(() => {}, 1000)"});`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"] });
    started.push(child);
    return child;
  };
  return { started, run };
};

const exited = (child: ChildProcess) => new Promise<void>((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once("exit", () => resolve())));
const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
};

test("each platform browses with its own OS browser, and a local-only run never browses the network", () => {
  const mac = browseCommand("darwin", false);
  assert.deepEqual([mac?.command, mac?.args], ["dns-sd", ["-B", "_runnerbox._tcp", "local."]]);
  assert.deepEqual(browseCommand("darwin", true)?.args, ["-lo", "-B", "_runnerbox._tcp", "local."]);
  assert.deepEqual(browseCommand("linux", false)?.args, ["--parsable", "--no-db-lookup", "_runnerbox._tcp"]);
  assert.equal(browseCommand("linux", true), null);
  assert.equal(browseCommand("win32", false), null);
});

test("found hosts are sent as they change, hostile names never, and stopping ends the browser", async () => {
  const fake = standIn([
    "Timestamp     A/R    Flags  if Domain               Service Type         Instance Name",
    "20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     example",
    "20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     -oProxyCommand=sh",
    "20:48:34.683  Rmv        0   4 local.               _runnerbox._tcp.     example",
  ]);
  const seen: Array<ReadonlyArray<string>> = [];
  const stop = browse((hosts) => seen.push(hosts), { platform: "darwin", localOnly: true, run: fake.run });
  await until(() => seen.length === 2);
  assert.deepEqual(seen, [["example.local"], []]);
  stop();
  await exited(fake.started[0]!);
});

test("a browser that's missing, can't start or is refused finds nothing and throws nothing", async () => {
  const seen: Array<ReadonlyArray<string>> = [];
  // What dns-sd prints when Local Network access is refused.
  const refused = standIn(["DNSService call failed -65570"]);
  const stop = browse((hosts) => seen.push(hosts), { platform: "darwin", localOnly: false, run: refused.run });
  await new Promise((resolve) => setTimeout(resolve, 200));
  stop();
  const missing = browse((hosts) => seen.push(hosts), { platform: "darwin", localOnly: false, run: () => spawn("/nonexistent/dns-sd", []) });
  const throwing = browse((hosts) => seen.push(hosts), {
    platform: "darwin",
    localOnly: false,
    run: () => {
      throw new Error("no such file");
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  missing();
  throwing();
  assert.deepEqual(seen, []);
});

test("a browser that ends, as when macOS refused it before the prompt was answered, starts again after a wait", async () => {
  const refused = standIn(["DNSService call failed -65570"], true);
  const found = standIn(["20:48:33.185  Add        2   4 local.               _runnerbox._tcp.     example"]);
  let runs = 0;
  const seen: Array<ReadonlyArray<string>> = [];
  const stop = browse((hosts) => seen.push(hosts), { platform: "darwin", localOnly: false, retryMs: [20], run: () => (++runs === 1 ? refused.run() : found.run()) });
  await until(() => seen.length === 1);
  assert.deepEqual(seen, [["example.local"]]);
  assert.equal(runs, 2);
  stop();
  await exited(found.started[0]!);
  // Stopped, it isn't started again.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(runs, 2);
});
