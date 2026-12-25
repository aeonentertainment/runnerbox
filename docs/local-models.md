# Local models

Agent threads can run on a model you serve on your own hardware, with Ollama, LM Studio, llama.cpp or vLLM, on the server's machine or on another one on your network. No Claude or Codex login is needed, and nothing goes to a model company: a turn's evidence goes only to the address you give.

Runnerbox runs these turns with a small agent loop of its own. It asks the model, runs the tool calls the model makes against runnerbox's own `/mcp`, with the same per-turn token and the same tools a Claude turn gets, and hands the results back until the model answers. No CLI is installed and nothing new is downloaded.

## Add one

Settings, Providers, Local model, **Add a local model**, in three steps.

- **Find models** asks this machine's own loopback for a server at each one's usual port: Ollama on 11434, LM Studio on 1234, llama.cpp on 8080 and vLLM on 8000. It never looks on your network, and only runs when you press it. It lists what answered; **How to start one** has the command for each that didn't, to copy. **Connect** covers any other address: a scheme, a host and a port, such as `http://192.168.1.20:11434`. A server that refuses without a key brings the Key field up beside the address.
- **Pick a model.** Each shows its size, the context a turn runs with and how much it takes, and, for a server on the runner machine, whether it fits in memory beside what CI holds there: its VMs at their latest size and the memory kept free for jobs. The estimate is rough, weights plus the context cache counted layer by layer from Ollama's metadata, so it says "may be slow or fail". Where the server doesn't say what each layer holds (LM Studio, llama.cpp, vLLM, or metadata it can't read), it says nothing about fit. Job VMs' own sizes aren't in what `up` records, so they aren't counted. The largest model that fits beside CI and can use tools is picked already. One that can't use tools can't be picked. Ollama's cloud models are counted, not listed.
- **Test and save.** Test runs one real tool call and says whether it works, how long the first word took and how fast it writes; under 10 tokens a second, an answer may take minutes. Under **More options**: **Context**, 32,768 tokens unless you change it, never more than the model, or the instance the server loaded, takes, and at least 16,384, since a thread's tools and instructions take about 5,000 and its answer a quarter; and **Key**, only for a server that asks for one, kept owner-only on the runner machine, never shown again, and sent only to the address it was saved for. Changing the address clears the key typed and the consent to send over your network.

The account is then in the composer's menu like any other, and can be the default. Monitors can use it too: a monitor's look runs on the account's own model, never Haiku.

Nothing falls back from a local account to Claude or Codex. A thread that ran on one that's since gone says so and waits for you to pick another; a local default that's gone leaves no default, and a turn or monitor look that needs one is refused.

## Which addresses

Runnerbox checks every request where it's made, not only in the form.

- This machine's loopback (`127.0.0.0/8`, `::1`, `localhost`): fine.
- Your own network: private addresses (`10/8`, `172.16/12`, `192.168/16`), CGNAT and tailnets (`100.64/10`), unique-local IPv6 (`fc00::/7`) and `.local` names. Each needs you to confirm that a thread's evidence, job and branch names and logs included, crosses that network to it. Over `http`, anyone on that network can read it; use `https` where the server has it.
- Anything else is refused: public addresses, link-local and cloud metadata addresses, credentials in the address, a path or a query, and any redirect.

A hostname is resolved once, and Runnerbox connects to an allowed address among the ones it has, this machine's first, and never resolves it again. A home network's name often also carries a public IPv6 address and a link-local one; those are passed over. A name with no allowed address is refused.

Saved servers are asked whether they're up whenever accounts are listed, such as on this page and in the composer. That sends the model's name, and its key if it has one, never a thread's evidence.

## Setting up each server

### Ollama

```sh
ollama pull gemma4:26b   # 18 GB, the best we measured; gpt-oss:20b needs less and does worse
ollama serve             # or open the Ollama app
```

Runnerbox speaks Ollama's own API, `/api/chat`, names the context with each request (`num_ctx`), and tells Ollama not to truncate or shift it (`truncate: false`, `shift: false`). Ollama's OpenAI-compatible endpoint can't set the context, and Ollama otherwise drops the oldest messages to fit, without a word. Add Ollama as Ollama: an Ollama server added as another kind is refused, since that would hide which of its models run on its cloud. Models Ollama serves from its cloud (a `:cloud` or `-cloud` name, or one `/api/tags` marks with `remote_host`) aren't offered. To reach Ollama from another machine, start it with `OLLAMA_HOST=0.0.0.0:11434`, which opens it to everyone on that network.

### LM Studio

```sh
lms server start
lms load <model> --context-length 32768
```

Or Developer, Start server, and load the model with that context in its settings. LM Studio runs a model at the context it was loaded with, which a request can't change, so a turn runs at that context and refuses to start until the model is loaded. LM Studio's own `/api/v1/models` says what's loaded and whether a model was trained for tools. What LM Studio's OpenAI-compatible endpoint does with a prompt longer than the loaded context isn't documented; Runnerbox keeps every request inside it, and fails a turn whose server reports a full context.

### llama.cpp

```sh
llama-server -m <model>.gguf --jinja -c 32768
```

`--jinja` turns on tool calls. Runnerbox reads the context from `/props` and budgets for it. llama.cpp refuses a request longer than its context, and the loop trims and asks again. Whether a model can call tools isn't always listed: press Test.

### vLLM

```sh
vllm serve <model> --enable-auto-tool-choice --tool-call-parser <parser> --max-model-len 32768
```

The tool-call parser must match the model, such as `hermes` or `llama3_json`; see vLLM's tool calling docs. Runnerbox reads `max_model_len` from `/v1/models`. vLLM refuses a request longer than that, and the loop trims and asks again. As with llama.cpp, press Test to see that tools work.

## How a turn is bounded

- The model sees only the tools this turn allows, and the loop runs only those. A call to another, with arguments that aren't a JSON object, or that the tool refuses, gets an error the model reads.
- The loop counts the context itself, counting digits, punctuation, hex and non-Latin text at about a token a character. When tool results outgrow it, the oldest go first, each replaced by a note the model reads, and no one result may take more than a quarter of what's left. A server that still refuses a request as too long gets it again, counted more cautiously, three times at most. A question that doesn't fit with the thread so far is refused with the numbers. A server that fills its whole context fails the turn rather than passing a cut-off conversation as an answer.
- Steps are bounded (12, 30 with a reproduce), and so are tool calls: 8 from one answer, 4 a step in a turn; the model is told what didn't run. Then one request without tools asks for the answer. An answer is at most a quarter of the context, up to 8,192 tokens, and an answer with nothing in it fails the turn and says so. A request waits at most 5 minutes for its first word, which covers loading the model, and 2 between chunks. A turn takes at most 25 minutes.
- Stop aborts the request in flight at once.
- The turn's token reaches only runnerbox's own `/mcp`, on a connection of its own that no proxy in the environment carries, and no request to the model server holds it.
- A reproduce on a local account starts with the network cut after its first command, as its switch shows; turn it on if the job needs it. With it on, a command the model runs can send what it read anywhere, whichever model runs it.

## What it's like

On one 48 GB Mac that was busy with other work, with gemma4:26b-a4b (Q4_K_M) on Ollama 0.40.26 and the fixture history: Test said "Works. First word in 2.5 s, 44.5 tokens a second". The four questions took 89 s to 175 s, most of it waiting on the model between tool calls, which the thread shows as "Working, 25s · 1m 40s in all". It read a failed job's log and named the failing assertion and file; it chained four tools to find the job that failed most and its slowest step on each runner type. It also misread how many jobs a kind runs at once, stated a memory limit no tool gave it, and proposed raising a container's memory limit when the item's own fix, fewer jobs at once, was the better one. Instructions written for small models didn't change that in three tries. Read its answers as a first look, and check what it proposes before you approve it.

## Reviews

Pick a local account under Settings, Reviews, Reviews run on, and pull request reviews run on it, one at a time. The model gets the diff and two tools over the pull request's head commit, `read_file` and `search_code`, read by the server itself, and nothing else.

A review runs in short steps rather than one long conversation, which is what made a small model useful:

1. **Suspects.** Each part of the change, a hunk with 40 lines around it, is asked two narrow questions: what happens the second time, after a retry or a failure halfway; and what happens with input that's empty, malformed or duplicated, or a call that fails.
2. **Trace.** Each suspect is traced in a conversation of its own, quoting the lines the code runs. The server checks every quote is really in the file near the line it names, and keeps a suspect only when two different quotes hold, one at the suspect's own lines. A trace that doesn't hold is tried once more, then left unsettled.
3. **Judgement.** The traced suspects, three at a time with their code in view, are judged real or not. Only those judged real are findings.

What to expect, on Gemma 4 26B (Q4) on a 48 GB M-series Mac busy with other work. It's a small sample, all from one owner's repositories:

- Ten past pull requests, first run with a prototype of this method: seven held 12 bugs another reviewer had found, and Gemma found 3 of the 12, one of them a real bug with money at stake. Three were clean: nothing on two, one small point on the third.
- With the prototype, on the five pull requests all three models read with the current prompts, holding 8 of those bugs, Gemma found 2, Claude Opus 5.5 found 3 and Claude Fable 5.2 found 5.
- This code, run again on the three where the prototype had found something, found the same 3. On one of the clean ones it again said nothing, and on another it raised three points, none of them confirmed.
- Most of its other findings aren't confirmed either way.
- A review took 2 to 39 minutes. One stops asking at 45 minutes, judges what it has traced for at most 4 more, and keeps what it proved.

So it finds some real bugs and misses most, and a local review gives findings and never an all-clear. It never says there's nothing to fix, never sets a passing status, and never makes a pull request safe to merge in the app. Its result says what it found, or that it found nothing and that this isn't an all-clear, then names the files it didn't read, whole or in part, and counts the suspects it couldn't settle. Earlier findings it can't check are kept apart, as not checked again; one closes once none of the code it quoted is left.

It posts nothing to GitHub, comment or status, until you turn on Post to GitHub for it in Settings, Reviews. Then its comment says which model wrote it on your machine, and its status fails while it found something and otherwise says it isn't an all-clear. That status never passes, so a branch rule that requires it blocks every merge. Picking another account, or changing the account's model or address, turns posting off again. It doesn't count toward the daily limit, and a new push replaces a review still running on an older commit.

## Limits

- Runnerbox checks where a request goes, not what the server does with it. A server on your machine that itself forwards to a cloud, such as LiteLLM or a proxy in front of a hosted API, sends evidence there, and Runnerbox can't tell. Point it only at servers that run the model themselves.
- Small models are worse at this than Claude or Codex: they call the wrong tool, stop early or misread a log. Test checks one tool call, not judgment.
- Token counts are estimates until the server reports one, so the loop leaves room. On a model with a small context, long threads hit the limit sooner than on Claude.
- Images go only to a model whose server says it reads them, or doesn't say.
- A server older than local models knows nothing of them. Going back to one, local accounts aren't listed and threads or monitors pinned to one refuse to run, but a local default becomes the built-in Claude account there, as an unknown default always has, and monitors left on would look on it. Turn monitors off, and make a Claude account the default if you mean to, before going back.
- It's tested against stand-ins for Ollama's, LM Studio's and llama.cpp's APIs, and its decoders checked against a real Ollama 0.40.26's model listing. No turn has run on a real model in CI.
