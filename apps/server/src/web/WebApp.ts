import { fileURLToPath } from "node:url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type AppArchive, readAppDir, unpackApp } from "./appArchive.ts";

// The web app's files, which `serve` answers at `/`: the archive scripts/build.ts writes into
// `runnerbox.js`, or, run from a checkout, apps/web/dist as built there, or the build
// RUNNERBOX_WEB_DIST names, as tests do with a small one. Unpacked on the first request, not at
// start. Null when there's neither, as in a checkout that never built the app.
declare const RUNNERBOX_WEB_APP: AppArchive | undefined;

const CHECKOUT_DIST = fileURLToPath(new URL("../../../web/dist/", import.meta.url));

export class WebApp extends Context.Service<WebApp, { readonly files: Effect.Effect<ReadonlyMap<string, Uint8Array> | null> }>()("runnerbox/server/web/WebApp") {}

const load = Effect.promise(async () => {
  if (typeof RUNNERBOX_WEB_APP === "object") return unpackApp(RUNNERBOX_WEB_APP);
  const files = await readAppDir(process.env.RUNNERBOX_WEB_DIST || CHECKOUT_DIST).catch(() => null);
  return files?.has("index.html") ? files : null;
});

export const layer = Layer.effect(
  WebApp,
  Effect.map(Effect.cached(load), (files) => WebApp.of({ files })),
);

export const layerTest = (files: ReadonlyMap<string, Uint8Array> | null) => Layer.succeed(WebApp, WebApp.of({ files: Effect.succeed(files) }));
