import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { registrarSocketPath } from "runnerbox/src/registrar/protocol.ts";
import type { RegistrarAnswer } from "runnerbox/src/registrar/protocol.ts";
import * as ServerPaths from "../config/ServerPaths.ts";
import { RegistrarRequest, RunnerRegistrar } from "./RunnerRegistrar.ts";

const MAX_REQUEST_BYTES = 16 * 1024;
const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(RegistrarRequest));

// A socket's path fits in about 104 bytes on a Mac and 108 on Linux; past that, listening fails with
// a bare EINVAL, so it says which path and what to do instead.
const listenFailed = (error: unknown, path: string) =>
  error instanceof Error && "code" in error && error.code === "EINVAL" && Buffer.byteLength(path) > 100
    ? new Error(`The state directory's path is too long for the server's socket: ${path} is ${Buffer.byteLength(path)} bytes, and a socket's path can be at most about 104 on a Mac or 108 on Linux. Set XDG_STATE_HOME to a shorter directory, such as ~/.rb, and run it again.`)
    : error;

// Listens at `<state>/.server/registrar/serve.sock` for the installs that register through the App:
// one JSON line in, one out. The directory is this user's alone, so only this user's `up` reaches it.
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerPaths.ServerPaths;
    const registrar = yield* RunnerRegistrar;
    const path = registrarSocketPath(stateDir);
    const answer = (line: string) =>
      decodeRequest(line).pipe(
        Effect.flatMap(registrar.answer),
        Effect.catchTag("SchemaError", () => Effect.succeed<RegistrarAnswer>({ ok: false, error: "That request isn't valid." })),
      );
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await chmod(dirname(path), 0o700);
        // A socket left by an earlier `serve` is replaced; anything else in its place is refused.
        const existing = await lstat(path).catch(() => null);
        if (existing && (!existing.isSocket() || existing.uid !== process.getuid?.())) throw new Error(`${path} isn't a socket this user made.`);
        if (existing) await unlink(path);
        const server = createServer((connection) => {
          let received = "";
          connection.setEncoding("utf8");
          connection.on("error", () => {});
          const reply = (response: RegistrarAnswer) => connection.end(`${JSON.stringify(response)}\n`);
          connection.on("data", (chunk: string) => {
            received += chunk;
            if (received.length > MAX_REQUEST_BYTES) return reply({ ok: false, error: "That request is too large." });
            const newline = received.indexOf("\n");
            if (newline < 0) return;
            connection.removeAllListeners("data");
            void run(answer(received.slice(0, newline))).then(reply);
          });
        });
        await new Promise<void>((resolve, reject) => {
          server.once("error", (error) => reject(listenFailed(error, path)));
          server.listen(path, () => resolve());
        });
        await chmod(path, 0o600);
        return server;
      }),
      (server) => Effect.sync(() => server.close()),
    );
  }),
);
