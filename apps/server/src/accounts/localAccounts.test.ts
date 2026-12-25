import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openSession, pairWithCode } from "@runnerbox/client-runtime";
import { ALL_SCOPES } from "@runnerbox/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { makeFakeProvider } from "../testing/FakeProvider.ts";
import { startTestServer } from "../testing/testServer.ts";
import { HARNESSES } from "../threads/provider/harnesses.ts";

type Server = Awaited<ReturnType<typeof startTestServer>>;
type Client = Effect.Success<ReturnType<typeof openSession>>["client"];

const KEY = "lm-example-0000000000-c3d4";

const withClient = async <A, E>(server: Server, use: (client: Client) => Effect.Effect<A, E>) => {
  const { code } = await server.createPairingCode(ALL_SCOPES);
  const { token } = await Effect.runPromise(pairWithCode(server.baseUrl, code, "app"));
  return Effect.runPromise(Effect.scoped(Effect.flatMap(openSession(server.baseUrl, token), ({ client }) => use(client))));
};

// The two account files as the last server before local models read them, each whole and strict
// about its drivers: one account it doesn't know, and it can't read the file at all.
const stored = <D extends Schema.Top>(driver: D) =>
  Schema.Struct({ id: Schema.String, driver, label: Schema.String, model: Schema.NullOr(Schema.String), apiKey: Schema.NullOr(Schema.String), home: Schema.optionalKey(Schema.NullOr(Schema.String)) });
const OlderAccountsFile = Schema.fromJsonString(Schema.Struct({ v: Schema.Literal(1), defaultId: Schema.String, builtInModel: Schema.NullOr(Schema.String), accounts: Schema.Array(stored(Schema.Literals(["claude"]))) }));
const OlderOthersFile = Schema.fromJsonString(Schema.Struct({ v: Schema.Literal(1), accounts: Schema.Array(stored(Schema.Literals(["codex"]))) }));

test("a local account lives in its own owner-only file, so a server from before local models still reads both account files whole, and gets the key nowhere", async () => {
  const codex = makeFakeProvider({ turns: [], models: HARNESSES.codex.models.slice(0, 1) });
  const server = await startTestServer({ provider: makeFakeProvider({ turns: [] }), codex });
  try {
    const listed = await withClient(server, (client) =>
      Effect.gen(function* () {
        yield* client["providers.save"]({ driver: "codex", label: "Codex, sign-in", model: null });
        const local = yield* client["providers.save"]({ driver: "local", label: "Workstation", model: null, apiKey: KEY, local: { url: "http://127.0.0.1:9", kind: "vllm", model: "publisher/model-8b", contextSize: 32_768, lan: false } });
        yield* client["accounts.setDefault"]({ id: local.id });
        return yield* client["providers.list"]();
      }),
    );
    const local = listed.find((provider) => provider.driver === "local")?.accounts[0];
    assert.deepEqual([local?.model, local?.keyLast4, local?.billing, local?.isDefault, local?.local?.url], ["publisher/model-8b", "c3d4", "api_key", true, "http://127.0.0.1:9"]);
    assert.ok(!JSON.stringify(listed).includes(KEY), "the key is never sent back");
    assert.match(String(local?.status.fix), /vLLM isn't running at http:\/\/127\.0\.0\.1:9\. Start vLLM/);

    const serverDir = join(server.stateDir, ".server");
    const claudeText = await readFile(join(serverDir, "accounts.json"), "utf8");
    const othersText = await readFile(join(serverDir, "provider-accounts.json"), "utf8");
    const claude = Schema.decodeUnknownSync(OlderAccountsFile)(claudeText);
    const others = Schema.decodeUnknownSync(OlderOthersFile)(othersText);
    assert.deepEqual(others.accounts.map((account) => account.driver), ["codex"], "an older server still sees its Codex account");
    // An older server can't find the default, and so, as it always has, runs new threads on the built-in account.
    assert.equal(claude.defaultId, local?.id);
    assert.ok(![claudeText, othersText].some((text) => text.includes(KEY) || text.includes('"driver": "local"')), "neither holds a local account or its key");
    const localPath = join(serverDir, "local-accounts.json");
    assert.ok((await readFile(localPath, "utf8")).includes(KEY));
    assert.equal((await stat(localPath)).mode & 0o777, 0o600);
  } finally {
    await server.close(false);
  }
  const again = await startTestServer({ stateDir: server.stateDir, provider: makeFakeProvider({ turns: [] }) });
  try {
    const providers = await withClient(again, (client) => client["providers.list"]());
    assert.deepEqual(providers.find((provider) => provider.driver === "local")?.accounts.map((account) => account.label), ["Workstation"], "a restart keeps it");
  } finally {
    await again.close();
  }
});
