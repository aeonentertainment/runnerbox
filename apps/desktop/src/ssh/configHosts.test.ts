import assert from "node:assert/strict";
import { test } from "node:test";
import { configHosts } from "./configHosts.ts";

test("names come from Host lines only, in order and once each, and patterns, negations and other keywords are left out", () => {
  const config = [
    "# Host commented",
    "Host example",
    "  HostName 192.0.2.10",
    "  User deploy",
    "  IdentityFile ~/.ssh/id_example",
    "Host example-2 example *.internal !example-3 build-?",
    "host=example-4",
    "HOST  \"example-5\"  # a trailing comment, example-6",
    "Host *",
    "  ForwardAgent no",
    "Match host example-7",
    "Include ~/.ssh/config.d/*",
    "Hostname example-8",
    "Host -oProxyCommand=evil",
    "Host example",
  ].join("\n");
  assert.deepEqual(configHosts(config), ["example", "example-2", "example-4", "example-5"]);
});

test("an empty or missing config offers nothing, and a long one is cut to fifty names", () => {
  assert.deepEqual(configHosts(""), []);
  const many = Array.from({ length: 80 }, (_, index) => `Host example-${index}`).join("\r\n");
  const names = configHosts(many);
  assert.equal(names.length, 50);
  assert.equal(names[49], "example-49");
});
