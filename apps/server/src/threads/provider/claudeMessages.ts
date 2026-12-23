import * as Schema from "effect/Schema";
import type { AccountProblem, ProviderEvent } from "./ProviderAdapter.ts";
import { SERVER_NAME } from "./claudeCommand.ts";

// The few lines of `claude --output-format=stream-json` a turn needs, decoded rather than trusted: text as it streams, finished
// text and tool calls, and the result, with what says the account can't be used: an API error's
// kind and a usage limit's reset. Anything else, and anything from a subagent, is skipped.

const TopLevel = { parent_tool_use_id: Schema.Null };
const StreamDelta = Schema.Struct({
  type: Schema.Literal("stream_event"),
  ...TopLevel,
  event: Schema.Struct({ type: Schema.Literal("content_block_delta"), delta: Schema.Struct({ type: Schema.Literal("text_delta"), text: Schema.String }) }),
});
const Block = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("tool_use"), name: Schema.String, input: Schema.Unknown }),
  Schema.Struct({ type: Schema.String }),
]);
// `error` is set on the message Claude Code writes for an API error, with its kind.
const Assistant = Schema.Struct({ type: Schema.Literal("assistant"), ...TopLevel, message: Schema.Struct({ content: Schema.Array(Block) }), error: Schema.optionalKey(Schema.String) });
// `resetsAt` is in epoch seconds.
const RateLimit = Schema.Struct({ type: Schema.Literal("rate_limit_event"), rate_limit_info: Schema.Struct({ status: Schema.String, resetsAt: Schema.optionalKey(Schema.Number) }) });
const Result = Schema.Struct({
  type: Schema.Literal("result"),
  subtype: Schema.String,
  is_error: Schema.Boolean,
  total_cost_usd: Schema.optionalKey(Schema.Number),
  result: Schema.optionalKey(Schema.String),
});
const Message = Schema.Union([StreamDelta, Assistant, Result, RateLimit]);
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Message));

const PREFIX = `mcp__${SERVER_NAME}__`;
const STOPPED: Record<string, string> = {
  error_max_turns: "The agent used all its steps without finishing.",
  error_during_execution: "Claude Code stopped with an error.",
};

// Which of the API errors Claude Code names are the account's, and so which kind, for an account
// that signs in or one with an API key. Any other, such as the API being overloaded, is the turn's own.
export function accountKind(apiError: string, byKey: boolean): AccountProblem["kind"] | null {
  switch (apiError) {
    case "oauth_org_not_allowed":
      return "refused";
    case "billing_error":
    case "account_on_hold":
      return byKey ? "no_credit" : "billing";
    case "authentication_failed":
      return byKey ? "key_refused" : "sign_in";
    case "verification_required":
      return "verify";
    case "rate_limit":
      return "limit";
    default:
      return null;
  }
}

// `apiError` on the message Claude Code writes for an API error, the kind it names it with, and
// `resetsAt`, in epoch milliseconds, when a usage limit refused the account and said when it
// resets. The result line that follows carries the error.
export type Decoded = { readonly events: ReadonlyArray<ProviderEvent>; readonly error: string | null; readonly apiError?: string; readonly resetsAt?: number };

export function decodeLine(line: string): Decoded {
  const decoded = decode(line);
  if (decoded._tag === "None") return { events: [], error: null };
  const value = decoded.value;
  switch (value.type) {
    case "stream_event":
      return { events: [{ _tag: "TextDelta", text: value.event.delta.text }], error: null };
    case "assistant": {
      return {
        events: value.message.content.flatMap((block): ProviderEvent[] =>
          "text" in block ? [{ _tag: "Text", text: block.text }] : "name" in block ? [{ _tag: "ToolCall", name: block.name.replace(PREFIX, ""), input: block.input }] : [],
        ),
        error: null,
        ...(value.error === undefined ? {} : { apiError: value.error }),
      };
    }
    case "rate_limit_event": {
      const { status, resetsAt } = value.rate_limit_info;
      return status === "rejected" && resetsAt !== undefined && Number.isFinite(resetsAt) ? { events: [], error: null, resetsAt: resetsAt * 1000 } : { events: [], error: null };
    }
    case "result":
      return value.is_error || value.subtype !== "success"
        ? { events: [], error: STOPPED[value.subtype] ?? (value.result?.slice(0, 300) || "Claude Code stopped with an error.") }
        : { events: [{ _tag: "Done", costUsd: value.total_cost_usd ?? null }], error: null };
  }
}
