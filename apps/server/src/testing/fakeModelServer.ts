import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in model server on loopback, for tests and the fixture server: Ollama's native API,
// llama.cpp's or LM Studio's OpenAI-compatible one. Each chat request plays the next scripted
// answer; every request is kept for a test to read.

export type ModelStep =
  | { readonly text: string }
  // `arguments` is the raw text the model writes, so a test can send some that aren't JSON. Over
  // the OpenAI dialect it arrives in three chunks.
  | { readonly tool: string; readonly arguments: string }
  // Sends the start of an answer, then drops the connection.
  | { readonly halt: true }
  // Sends the start of an answer, then waits until the client goes.
  | { readonly hang: true };

export type FakeModel = { readonly name: string; readonly tools: boolean; readonly context: number; readonly cloud?: boolean; readonly sizeBytes?: number; readonly parameters?: string };

export async function startFakeModelServer(options: {
  readonly dialect: "ollama" | "llamacpp" | "lmstudio";
  readonly models?: ReadonlyArray<FakeModel>;
  readonly answers?: ReadonlyArray<ReadonlyArray<ModelStep>>;
  // Answers chosen by what's asked, over `answers`, for a script that can't know the order.
  readonly answerFor?: (body: unknown) => ReadonlyArray<ModelStep>;
  // Every request answers with a redirect.
  readonly redirect?: boolean;
  // Requests to this path get their connection dropped before any answer, as a server restarting does.
  readonly dropOn?: string;
  // Ollama refuses a chat longer than its `num_ctx` when told not to truncate, as 0.40.26 does,
  // counting a token for each run of letters and each other character, as digit-splitting
  // tokenizers do. Told to truncate, it would drop the oldest messages instead.
  readonly countsContext?: boolean;
  readonly delayMs?: number;
}) {
  const models = options.models ?? [{ name: "example-model", tools: true, context: 131_072 }];
  const requests: Array<{ readonly path: string; readonly body: unknown; readonly authorization: string | undefined }> = [];
  let chats = 0;
  let hangsClosed = 0;
  const pause = () => new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 0));

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const ollamaLine = (res: ServerResponse, message: object) => res.write(`${JSON.stringify({ model: "m", message: { role: "assistant", content: "", ...message }, done: false })}\n`);
  const sse = (res: ServerResponse, event: object) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  const play = async (res: ServerResponse, steps: ReadonlyArray<ModelStep>, prompt: number, onClose: Promise<void>) => {
    const ollama = options.dialect === "ollama";
    res.writeHead(200, { "content-type": ollama ? "application/x-ndjson" : "text/event-stream" });
    let calls = 0;
    for (const step of steps) {
      await pause();
      if ("text" in step) {
        const half = Math.ceil(step.text.length / 2);
        for (const piece of [step.text.slice(0, half), step.text.slice(half)]) (ollama ? ollamaLine(res, { content: piece }) : sse(res, { choices: [{ delta: { content: piece } }] }));
      } else if ("tool" in step) {
        if (ollama) {
          let args: unknown = step.arguments;
          try {
            args = JSON.parse(step.arguments);
          } catch {
            // Sent as the text it is.
          }
          ollamaLine(res, { tool_calls: [{ function: { name: step.tool, arguments: args } }] });
        } else {
          const third = Math.ceil(step.arguments.length / 3);
          const index = calls;
          sse(res, { choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, type: "function", function: { name: step.tool, arguments: step.arguments.slice(0, third) } }] } }] });
          sse(res, { choices: [{ delta: { tool_calls: [{ index, function: { arguments: step.arguments.slice(third, third * 2) } }] } }] });
          sse(res, { choices: [{ delta: { tool_calls: [{ index, function: { arguments: step.arguments.slice(third * 2) } }] } }] });
        }
        calls += 1;
      } else if ("halt" in step) {
        res.socket?.destroy();
        return;
      } else {
        await onClose;
        hangsClosed += 1;
        return;
      }
    }
    const finish = calls > 0 ? "tool_calls" : "stop";
    if (ollama) res.end(`${JSON.stringify({ model: "m", message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: prompt, eval_count: 12, eval_duration: 400_000_000 })}\n`);
    else {
      sse(res, { choices: [{ delta: {}, finish_reason: finish }] });
      sse(res, { choices: [], usage: { prompt_tokens: prompt, completion_tokens: 12 } });
      res.end("data: [DONE]\n\n");
    }
  };

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    const closed = new Promise<void>((resolve) => res.on("close", () => resolve()));
    req.on("end", () => {
      const path = req.url ?? "";
      const body: unknown = raw === "" ? null : JSON.parse(raw);
      requests.push({ path, body, authorization: req.headers.authorization });
      if (options.dropOn === path) {
        req.socket.destroy();
        return;
      }
      if (options.redirect) {
        res.writeHead(302, { location: "http://203.0.113.9/" });
        res.end();
        return;
      }
      const named = typeof body === "object" && body !== null && "model" in body ? String(body.model) : "";
      const isChat = (options.dialect === "ollama" && path === "/api/chat") || (options.dialect !== "ollama" && path === "/v1/chat/completions");
      if (isChat && options.countsContext && typeof body === "object" && body !== null && "options" in body && "messages" in body) {
        const tokens = (text: string) => (text.match(/[A-Za-z]+|\s+|[^A-Za-z\s]/g) ?? []).length;
        const used = tokens(JSON.stringify(body.messages)) + tokens(JSON.stringify("tools" in body ? body.tools : []));
        const limit = typeof body.options === "object" && body.options !== null && "num_ctx" in body.options ? Number(body.options.num_ctx) : Infinity;
        if (used > limit && "truncate" in body && body.truncate === false) {
          requests.push({ path: "refused", body: { used, limit }, authorization: undefined });
          return json(res, 400, { error: "the input length exceeds the context length" });
        }
      }
      if (isChat) {
        const steps = options.answerFor?.(body) ?? options.answers?.[chats] ?? [{ text: "Nothing more to say." }];
        chats += 1;
        // A rough count of the prompt, as servers report it.
        void play(res, steps, Math.ceil(raw.length / 4), closed);
        return;
      }
      if (options.dialect === "ollama") {
        if (path === "/api/tags") return json(res, 200, { models: models.map((model) => ({ name: model.name, size: model.sizeBytes ?? 13_000_000_000, details: { parameter_size: model.parameters ?? "20.9B" }, ...(model.cloud ? { remote_host: "https://ollama.com:443", remote_model: model.name } : {}) })) });
        if (path === "/api/ps") return json(res, 200, { models: [] });
        if (path === "/api/show") {
          const model = models.find((each) => each.name === named);
          if (!model) return json(res, 404, { error: `model '${named}' not found` });
          return json(res, 200, { capabilities: model.tools ? ["completion", "tools"] : ["completion"], model_info: { "example.rope.scaling.original_context_length": 4096, "example.context_length": model.context, "example.block_count": 24, "example.attention.head_count_kv": 8, "example.attention.key_length": 64, "example.attention.value_length": 64 } });
        }
      }
      if (options.dialect === "llamacpp") {
        if (path === "/v1/models") return json(res, 200, { object: "list", data: models.map((model) => ({ id: model.name, object: "model", owned_by: "llamacpp", meta: { n_ctx_train: model.context, size: 4_000_000_000 } })) });
        if (path === "/props") return json(res, 200, { default_generation_settings: { n_ctx: models[0]?.context ?? 4096 } });
      }
      if (options.dialect === "lmstudio" && path === "/api/v1/models") {
        return json(res, 200, { models: models.map((model) => ({ type: "llm", key: model.name, max_context_length: model.context, capabilities: { trained_for_tool_use: model.tools }, loaded_instances: [{ id: model.name, config: { context_length: model.context } }] })) });
      }
      json(res, 404, { error: "not found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    // The chat requests' bodies, in order.
    chats: () => requests.filter((each) => each.path === "/api/chat" || each.path === "/v1/chat/completions").map((each) => each.body),
    // How many hanging answers the client walked away from.
    hangsClosed: () => hangsClosed,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
