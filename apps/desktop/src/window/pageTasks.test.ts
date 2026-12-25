import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { pageTasks } from "./pageTasks.ts";

const page = (id: number) => Object.assign(new EventEmitter(), { id });

// Starts a task on `on` and returns whether it has been stopped.
const started = (tasks: ReturnType<typeof pageTasks>, on: ReturnType<typeof page>) => {
  const state = { stopped: false };
  tasks.start(on, () => () => void (state.stopped = true));
  return state;
};

test("a page's task stops when it's stopped, replaced, navigated, crashed, gone or the app quits", () => {
  const tasks = pageTasks();
  const one = page(1);
  const cases: Array<[string, () => void]> = [
    ["stop", () => tasks.stop(1)],
    ["did-navigate", () => one.emit("did-navigate")],
    ["render-process-gone", () => one.emit("render-process-gone")],
    ["stopAll", () => tasks.stopAll()],
    ["destroyed", () => one.emit("destroyed")],
  ];
  for (const [name, end] of cases) {
    const task = started(tasks, one);
    assert.equal(task.stopped, false, name);
    end();
    assert.equal(task.stopped, true, name);
  }
  const first = started(tasks, one);
  const second = started(tasks, one);
  assert.deepEqual([first.stopped, second.stopped], [true, false]);
});

test("one page's task leaves another's running, and a page is watched once", () => {
  const tasks = pageTasks();
  const one = page(1);
  const two = page(2);
  started(tasks, one);
  started(tasks, one);
  const other = started(tasks, two);
  one.emit("did-navigate");
  assert.equal(other.stopped, false);
  assert.equal(one.listenerCount("did-navigate"), 1);
});
