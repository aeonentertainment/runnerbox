import { request as httpRequest } from "node:http";
import * as Schema from "effect/Schema";
import type { ToolSpec } from "./chat.ts";

// The loop's client of runnerbox's own `/mcp` on loopback, with the turn's token: Streamable HTTP,
// just enough to list tools and call them. The token goes only in the Authorization header, over a
// connection of its own: never through a proxy the environment names, as `fetch` may take one.

const PROTOCOL = "2025-06-18";
const MAX_BYTES = 16 * 1024 * 1024;

// A refusal by `/mcp` itself, such as arguments a tool's schema doesn't take.
class ToolRefused extends Error {}
const Listed = Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.optional(Schema.String), inputSchema: Schema.optional(Schema.Unknown) })) });
const Called = Schema.Struct({ content: Schema.optional(Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }))), isError: Schema.optional(Schema.Boolean) });
const Envelope = Schema.Struct({ result: Schema.optional(Schema.Unknown), error: Schema.optional(Schema.Struct({ message: Schema.String })) });
const decodeListed = Schema.decodeUnknownOption(Listed);
const decodeCalled = Schema.decodeUnknownOption(Called);
const decodeEnvelope = Schema.decodeUnknownOption(Envelope);

export type ToolOutcome = { readonly text: string; readonly isError: boolean };
export type McpTools = {
  readonly list: () => Promise<ReadonlyArray<ToolSpec>>;
  readonly call: (name: string, input: unknown) => Promise<ToolOutcome>;
};

export function mcpTools(mcp: { readonly url: string; readonly token: string }, signal: AbortSignal): McpTools {
  let sessionId: string | null = null;
  let id = 0;
  const url = new URL(mcp.url);
  const post = async (body: object) => {
    const payload = JSON.stringify(body);
    const { status, text } = await new Promise<{ readonly status: number; readonly text: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: url.hostname.replace(/^\[|\]$/g, ""),
          port: url.port,
          path: url.pathname,
          method: "POST",
          agent: false,
          signal,
          headers: {
            authorization: `Bearer ${mcp.token}`,
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": PROTOCOL,
            ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
          },
        },
        (response) => {
          const session = response.headers["mcp-session-id"];
          if (typeof session === "string") sessionId ??= session;
          const chunks: Array<Buffer> = [];
          let bytes = 0;
          response.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > MAX_BYTES) response.destroy(new Error("Runnerbox's tools answered with more than the loop reads."));
            else chunks.push(chunk);
          });
          response.on("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
          response.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
    if (status < 200 || status >= 300) throw new Error(`Runnerbox's tools answered HTTP ${status}.`);
    // One JSON body, or one server-sent event carrying it.
    const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? "");
    const parsed: unknown = json === "" ? null : JSON.parse(json);
    return parsed;
  };
  const request = async (method: string, params: object) => {
    const envelope = decodeEnvelope(await post({ jsonrpc: "2.0", id: ++id, method, params }));
    if (envelope._tag === "None") throw new Error(`Runnerbox's tools answered ${method} in a way the loop couldn't read.`);
    if (envelope.value.error) throw new ToolRefused(envelope.value.error.message);
    return envelope.value.result;
  };
  let ready: Promise<void> | null = null;
  const initialize = () =>
    (ready ??= (async () => {
      await request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "runnerbox-local", version: "1" } });
      await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    })());

  return {
    list: async () => {
      await initialize();
      const listed = decodeListed(await request("tools/list", {}));
      if (listed._tag === "None") throw new Error("Runnerbox's tools listed themselves in a way the loop couldn't read.");
      return listed.value.tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", parameters: tool.inputSchema ?? { type: "object", properties: {} } }));
    },
    call: async (name, input) => {
      await initialize();
      const answer = await request("tools/call", { name, arguments: input }).catch((error: unknown) => {
        if (error instanceof ToolRefused) return { content: [{ type: "text", text: error.message }], isError: true };
        throw error;
      });
      const called = decodeCalled(answer);
      if (called._tag === "None") return { text: "The tool answered in a way Runnerbox couldn't read.", isError: true };
      return { text: (called.value.content ?? []).map((part) => part.text ?? "").join(""), isError: called.value.isError === true };
    },
  };
}
