import * as Schema from "effect/Schema";
import type { ToolSpec } from "./chat.ts";

// The loop's client of runnerbox's own `/mcp` on loopback, with the turn's token: Streamable HTTP,
// just enough to list tools and call them. The token goes only in the Authorization header.

const PROTOCOL = "2025-06-18";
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
  const post = async (body: object) => {
    const response = await fetch(mcp.url, {
      method: "POST",
      signal,
      redirect: "error",
      headers: {
        authorization: `Bearer ${mcp.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
      },
      body: JSON.stringify(body),
    });
    sessionId ??= response.headers.get("mcp-session-id");
    const text = await response.text();
    if (!response.ok) throw new Error(`Runnerbox's tools answered HTTP ${response.status}.`);
    // One JSON body, or one server-sent event carrying it.
    const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? "");
    const parsed: unknown = json === "" ? null : JSON.parse(json);
    return parsed;
  };
  const request = async (method: string, params: object) => {
    const envelope = decodeEnvelope(await post({ jsonrpc: "2.0", id: ++id, method, params }));
    if (envelope._tag === "None") throw new Error(`Runnerbox's tools answered ${method} in a way the loop couldn't read.`);
    if (envelope.value.error) throw new Error(envelope.value.error.message);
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
      const called = decodeCalled(await request("tools/call", { name, arguments: input }));
      if (called._tag === "None") return { text: "The tool answered in a way Runnerbox couldn't read.", isError: true };
      return { text: (called.value.content ?? []).map((part) => part.text ?? "").join(""), isError: called.value.isError === true };
    },
  };
}
