import assert from "node:assert/strict";
import { test } from "node:test";
import { signedInUser } from "./signedInUser.ts";

const token = (claims: unknown) => `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

test("the signed-in user is the access token's subject, and only a user's ID counts", () => {
  assert.equal(signedInUser(token({ sub: "user_example", client_id: "cli" })), "user_example");
  assert.equal(signedInUser(token({ sub: "org_example" })), undefined);
  assert.equal(signedInUser("opaque-token"), undefined);
});
