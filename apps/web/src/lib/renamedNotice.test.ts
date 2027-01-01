import assert from "node:assert/strict";
import { test } from "node:test";
import { renamedNotice } from "./renamedNotice.ts";

test("a renamed machine is named as it's reached now and as it usually is, with Avahi's restart to copy on Linux alone", () => {
  const avahi = renamedNotice({ enabled: true, state: "announcing", renamed: { name: "example-2", usual: "example", responder: "avahi" } });
  assert.equal(
    avahi?.words,
    "This machine is going by example-2.local. Something on the network, often its own second connection, already had example.local. The app still finds it. Restarting Avahi there usually gets example.local back:",
  );
  assert.equal(avahi?.command, "sudo systemctl restart avahi-daemon");
  const mac = renamedNotice({ enabled: true, state: "announcing", renamed: { name: "example-2", usual: "example", responder: "mdnsresponder" } });
  assert.equal(mac?.command, null);
  assert.match(mac?.words ?? "", /System Settings, General, Sharing, Local hostname\.$/);
});

test("while it doesn't announce, the app doesn't find it by the old name, and the notice says so; with the names alike, there's none", () => {
  const off = renamedNotice({ enabled: false, state: "off", renamed: { name: "example-2", usual: "example", responder: "avahi" } });
  assert.match(off?.words ?? "", /Until the name is back, the app reaches it only as example-2\.local\./);
  assert.equal(renamedNotice({ enabled: true, state: "announcing" }), null);
});
