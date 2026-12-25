import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { LocalModelError } from "@runnerbox/contracts";
import type { Target } from "./address.ts";

// The only requests Runnerbox makes to a model server: these paths, to the address the policy
// checked, never following a redirect, each bounded in time and size. A key, when the account has
// one, goes only in the Authorization header.

export const API_PATHS = ["/api/tags", "/api/show", "/api/ps", "/api/chat", "/v1/models", "/v1/chat/completions", "/api/v1/models", "/props"] as const;
export type ApiPath = (typeof API_PATHS)[number];

export type Endpoint = { readonly target: Target; readonly apiKey: string | null };

// `firstByteMs` covers connecting and the server's first byte, which for a turn includes loading
// the model from disk. `idleMs` is the longest gap between chunks after that.
export type Limits = { readonly firstByteMs: number; readonly idleMs: number; readonly totalMs: number; readonly maxBytes: number };
export const LISTING: Limits = { firstByteMs: 15_000, idleMs: 15_000, totalMs: 30_000, maxBytes: 16 * 1024 * 1024 };
export const GENERATION: Limits = { firstByteMs: 300_000, idleMs: 120_000, totalMs: 600_000, maxBytes: 4 * 1024 * 1024 };

const failure = (reason: LocalModelError["reason"], detail: string) => new LocalModelError({ reason, detail });
// A server that restarts drops what it was answering, at the start of a turn or partway through.
export const restarted = (url: string) => `${url} closed the connection before it answered. If it just restarted, ask again.`;

// The server's own words about a failed request, from the usual JSON error shapes, kept short,
// with the account's key taken out wherever the server echoed it.
const errorText = (body: string, apiKey: string | null) => {
  const text = serverWords(body);
  return apiKey === null ? text : text.split(apiKey).join("[key]");
};
function serverWords(body: string) {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const { error } = parsed;
      if (typeof error === "string") return error.slice(0, 300);
      if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") return error.message.slice(0, 300);
    }
  } catch {
    // Not JSON: the text itself.
  }
  return body.trim().slice(0, 300);
}

export type Reply = { readonly status: number; readonly chunks: AsyncIterable<string> };

// Sends one request. A stop through `signal` aborts it at once and rejects with the signal's reason;
// every other failure is a LocalModelError. A non-2xx answer is read whole and failed with its text,
// except 404, which callers telling servers apart get back as a status.
export async function send(endpoint: Endpoint, method: "GET" | "POST", path: ApiPath, body: unknown, limits: Limits, signal?: AbortSignal): Promise<Reply> {
  if (!API_PATHS.includes(path)) throw failure("bad_response", "Runnerbox only uses a model server's own API paths.");
  const { target } = endpoint;
  const local = new AbortController();
  let timedOut: string | null = null;
  const expire = (why: string) => {
    timedOut = why;
    local.abort();
  };
  const stop = () => local.abort(signal?.reason);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  // Unref'd: an answer nobody reads any more mustn't keep the process up.
  const timer = (ms: number, why: string) => setTimeout(() => expire(why), ms).unref();
  const total = timer(limits.totalMs, `${target.url} didn't finish in ${Math.round(limits.totalMs / 1000)} s.`);
  let idle = timer(limits.firstByteMs, `${target.url} didn't answer in ${Math.round(limits.firstByteMs / 1000)} s.`);
  const done = () => {
    clearTimeout(total);
    clearTimeout(idle);
    signal?.removeEventListener("abort", stop);
  };
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = {
    // The name typed, so a server that checks Host still answers; the connection is to the checked address.
    host: target.port === (target.https ? 443 : 80) ? bracket(target.hostname) : `${bracket(target.hostname)}:${target.port}`,
    accept: "application/json, application/x-ndjson, text/event-stream",
    ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }),
    ...(endpoint.apiKey === null ? {} : { authorization: `Bearer ${endpoint.apiKey}` }),
  };
  const options = {
    host: target.address,
    port: target.port,
    path,
    method,
    headers,
    signal: local.signal,
    agent: false as const,
    // A certificate is checked against the name typed, not the address connected to.
    ...(target.https && isIP(target.hostname) === 0 ? { servername: target.hostname } : {}),
  };
  const fail = (error: unknown): never => {
    done();
    if (signal?.aborted) throw signal.reason;
    if (timedOut !== null) throw failure("timeout", timedOut);
    if (error instanceof LocalModelError) throw error;
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    if (code === "ECONNREFUSED") throw failure("unreachable", `Nothing answers at ${target.url}.`);
    if (code === "ECONNRESET" || code === "EPIPE") throw failure("bad_response", restarted(target.url));
    if (code.startsWith("ERR_TLS") || code.includes("CERT") || code === "DEPTH_ZERO_SELF_SIGNED_CERT") throw failure("unreachable", `${target.url}'s certificate isn't one this machine trusts.`);
    throw failure("unreachable", `Couldn't reach ${target.url}${code === "" ? "" : ` (${code})`}.`);
  };
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = (target.https ? httpsRequest : httpRequest)(options, resolve);
    req.on("error", reject);
    req.end(payload);
  }).catch(fail);
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400) {
    response.destroy();
    fail(failure("address_refused", `${target.url} answered with a redirect, which Runnerbox doesn't follow.`));
  }
  const read = async function* () {
    let bytes = 0;
    // One decoder for the whole answer, so a character split across chunks arrives whole.
    const decoder = new TextDecoder("utf-8");
    try {
      for await (const chunk of response) {
        const buffer = chunk instanceof Buffer ? chunk : Buffer.from(String(chunk));
        bytes += buffer.length;
        if (bytes > limits.maxBytes) throw failure("bad_response", `${target.url} sent more than ${Math.round(limits.maxBytes / 1024 / 1024)} MB in one answer, so Runnerbox stopped reading.`);
        clearTimeout(idle);
        idle = timer(limits.idleMs, `${target.url} went quiet for ${Math.round(limits.idleMs / 1000)} s.`);
        const text = decoder.decode(buffer, { stream: true });
        if (text !== "") yield text;
      }
      if (!response.complete) throw failure("bad_response", `${target.url} stopped partway through its answer.`);
      const rest = decoder.decode();
      if (rest !== "") yield rest;
      done();
    } catch (error) {
      // A connection that drops mid-answer, rather than a stop, a timeout or a limit.
      fail(error instanceof LocalModelError || signal?.aborted || timedOut !== null ? error : failure("bad_response", `${target.url} stopped partway through its answer.`));
    } finally {
      response.destroy();
      done();
    }
  };
  // Headers can come long before the first byte of an answer, as Ollama's do while it loads a
  // model, so the first chunk gets the first-byte wait too.
  clearTimeout(idle);
  idle = timer(limits.firstByteMs, `${target.url} didn't answer in ${Math.round(limits.firstByteMs / 1000)} s.`);
  if (status >= 200 && status < 300) return { status, chunks: read() };
  const text = await collect(read());
  if (status === 401 || status === 403) throw failure("key_refused", `${target.url} refused Runnerbox's request: ${errorText(text, endpoint.apiKey) || `HTTP ${status}`}. Check the server's key.`);
  if (status === 404) return { status, chunks: (async function* () {})() };
  throw failure("bad_response", `${target.url} answered HTTP ${status}${text === "" ? "" : `: ${errorText(text, endpoint.apiKey)}`}`);
}

const bracket = (hostname: string) => (isIP(hostname) === 6 ? `[${hostname}]` : hostname);

async function collect(chunks: AsyncIterable<string>) {
  let text = "";
  for await (const chunk of chunks) text += chunk;
  return text;
}

// A whole JSON answer, or null when the server has no such path.
export async function getJson(endpoint: Endpoint, method: "GET" | "POST", path: ApiPath, body: unknown, limits: Limits, signal?: AbortSignal): Promise<unknown> {
  const reply = await send(endpoint, method, path, body, limits, signal);
  if (reply.status === 404) return null;
  const text = await collect(reply.chunks);
  try {
    return JSON.parse(text);
  } catch {
    throw failure("not_a_model_server", `${endpoint.target.url}${path} didn't answer with JSON, so it isn't a model server Runnerbox knows.`);
  }
}

// Splits a streamed body into lines, for NDJSON and server-sent events alike.
export async function* lines(chunks: AsyncIterable<string>) {
  let pending = "";
  for await (const chunk of chunks) {
    pending += chunk;
    const parts = pending.split("\n");
    pending = parts.pop() ?? "";
    for (const line of parts) if (line.trim() !== "") yield line.replace(/\r$/, "");
  }
  if (pending.trim() !== "") yield pending;
}
