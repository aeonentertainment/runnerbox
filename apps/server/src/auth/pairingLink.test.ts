import assert from "node:assert/strict";
import { test } from "node:test";
import { pairingLinkFor } from "./pairingLink.ts";

// The same link the web app's `pairingLink.test.ts` reads, so the two sides can't drift apart.
const LINK = "https://app.example.com/pair#address=https%3A%2F%2Fexample.com&code=ABCDE-FGHJK-LMNPQ-RSTUV";

test("the link holds the server's origin and the code in the fragment, under the app's path", () => {
  assert.equal(pairingLinkFor({ address: "https://example.com", app: "https://app.example.com" })?.("ABCDE-FGHJK-LMNPQ-RSTUV"), LINK);
  assert.equal(
    pairingLinkFor({ address: "http://127.0.0.1:4517/", app: "http://localhost:5173/runnerbox" })?.("ABCDE"),
    "http://localhost:5173/runnerbox/pair#address=http%3A%2F%2F127.0.0.1%3A4517&code=ABCDE",
  );
  assert.equal(pairingLinkFor({ address: undefined, app: undefined }), undefined);
});

test("each flag goes by the page's rule, and neither works alone", () => {
  const refused: ReadonlyArray<[string | undefined, string | undefined, RegExp]> = [
    [undefined, "https://app.example.com", /can't know where this server is/],
    ["https://example.com", undefined, /needs --app/],
    ["http://example.com", "https://app.example.com", /--address must be https/],
    ["http://[::1]:4517", "https://app.example.com", /--address must be https/],
    ["example.com", "https://app.example.com", /--address must be a full URL/],
    ["https://user:secret@example.com", "https://app.example.com", /--address can't carry a user name/],
    ["https://example.com/?a=1", "https://app.example.com", /--address can't have a query/],
    ["https://example.com/runnerbox", "https://app.example.com", /origin alone/],
    ["https://example.com", "http://app.example.com", /--app must be https/],
    ["https://example.com", "https://app.example.com/#x", /--app can't have a query or a fragment/],
  ];
  for (const [address, app, message] of refused) assert.throws(() => pairingLinkFor({ address, app }), message, `${address} ${app}`);
});
