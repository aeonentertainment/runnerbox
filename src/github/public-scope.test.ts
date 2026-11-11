import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { refusePublicScope } from "./public-scope.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function respondWith(body: unknown, status = 200) {
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status });
  };
  return urls;
}

test("a private repository passes and a public one is refused", async () => {
  const urls = respondWith({ private: true });
  await refusePublicScope({ repo: "acme/app" }, "t");
  assert.deepEqual(urls, ["https://api.github.com/repos/acme/app"]);

  respondWith({ private: false });
  await assert.rejects(refusePublicScope({ repo: "acme/app" }, "t"), /acme\/app is public/);
});

test("an org is refused only when its runner group allows public repositories", async () => {
  const urls = respondWith({ allows_public_repositories: false });
  await refusePublicScope({ org: "acme" }, "t");
  assert.deepEqual(urls, ["https://api.github.com/orgs/acme/actions/runner-groups/1"]);

  respondWith({ allows_public_repositories: true });
  await assert.rejects(refusePublicScope({ org: "acme" }, "t"), /allows public repositories/);
});

test("a lookup that fails or answers nothing is refused, without the token", async () => {
  respondWith({}, 403);
  await assert.rejects(refusePublicScope({ repo: "acme/app" }, "secret-token"), (error: Error) => {
    assert.equal(error.message, "Could not check for public repositories: GitHub returned 403");
    return true;
  });

  respondWith({});
  await assert.rejects(refusePublicScope({ org: "acme" }, "t"), /didn't say/);
});
