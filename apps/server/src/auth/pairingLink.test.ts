import assert from "node:assert/strict";
import { test } from "node:test";
import { readPairingLink } from "@runnerbox/contracts";
import { pairingLinkFor } from "./pairingLink.ts";

test("each flag must be an origin the page accepts, and neither works alone", () => {
  assert.equal(pairingLinkFor({ address: undefined, app: undefined }), undefined);
  const refused: ReadonlyArray<[string | undefined, string | undefined, RegExp]> = [
    [undefined, "https://app.example.com", /can't know where this server is/],
    ["https://example.com", undefined, /needs --app/],
    ["http://example.com", "https://app.example.com", /--address must be https/],
    ["example.com", "https://app.example.com", /--address must be a full URL/],
    ["https://user:secret@example.com", "https://app.example.com", /--address can't carry a user name/],
    ["https://example.com/?a=1", "https://app.example.com", /--address is the server's origin alone/],
    ["https://example.com/runnerbox", "https://app.example.com", /--address is the server's origin alone/],
    ["https://example.com", "http://app.example.com", /--app must be https/],
    ["https://example.com", "https://app.example.com/runnerbox", /served at the root of its host/],
    ["https://example.com", "https://app.example.com/pair", /served at the root of its host/],
    ["https://example.com", "https://app.example.com/#x", /served at the root of its host/],
  ];
  for (const [address, app, message] of refused) assert.throws(() => pairingLinkFor({ address, app }), message, `${address} ${app}`);
});

test("the link the command prints is one the page reads back as the server and the code, on the app it names", () => {
  const made = pairingLinkFor({ address: "https://example.com/", app: "https://APP.example.com/" });
  const link = made?.link("ABCDE-FGHJK") ?? "";
  assert.deepEqual(readPairingLink(link, "/"), { address: "https://example.com", code: "ABCDE-FGHJK" });
  assert.equal(made?.app, "https://app.example.com");
  assert.ok(link.startsWith(`${made?.app}/pair#`));
});
