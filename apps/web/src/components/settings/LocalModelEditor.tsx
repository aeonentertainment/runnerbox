import { LOCAL_CONTEXT_DEFAULT, LOCAL_CONTEXT_MIN, type LocalDiscovery, type LocalModel, type LocalServer, type LocalServerKind, type LocalTestResult, type Provider, type ProviderAccount } from "@runnerbox/contracts";
import { CheckIcon, ChevronRightIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { billingWords, statusWords } from "../../lib/accountWords.ts";
import { useActiveEnvironment } from "../../hooks/useEnvironment.ts";
import { bestModel, isLoopback, type Machine, modelFacts, testWords } from "../../lib/localModelWords.ts";
import { cn } from "../../lib/utils.ts";
import { runtime } from "../../runtime.ts";
import { MessageCopyButton } from "../chat/MessageCopyButton.tsx";
import { Button } from "../ui/button.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Input } from "../ui/input.tsx";
import type { AccountActions } from "./ProviderAccountEditor.tsx";
import { SettingsRow, SettingsSection } from "./settingsLayout.tsx";
import { StatusDot } from "./StatusDot.tsx";

const errorText = (error: unknown) => (error instanceof Error ? error.message : "That didn't work.");
const MAX_CONTEXT = 1_048_576;
type Busy = "find" | "connect" | "test" | "save" | null;
// The same address however it's typed: `HTTP://Studio.local:80/` is `http://studio.local`.
const originOf = (text: string) => (URL.canParse(text.trim()) ? new URL(text.trim()).origin : text.trim());
// The label an account gets for its model, which follows the model until the owner edits it.
const labelFor = (server: { readonly label: string } | null, model: string) => `${server?.label ?? "Local"}, ${model}`;
// Why a model can't be picked, in the list's words.
const whyNot = (model: LocalModel) => (model.tools === "no" ? "Can't use tools, so it can't work here." : model.unusable);
// A server's own refusal of the key it got, or of none.
const refusedKey = (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "key_refused";
// Servers that didn't answer, named as a list: "LM Studio, llama.cpp and vLLM".
const named = (labels: ReadonlyArray<string>) => (labels.length < 2 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`);

// A local model's account, new or opened, in three steps that show as each becomes useful: find a
// server or connect to one, pick a model, test and save. Nothing is asked of the network until a
// button is pressed, and finding never goes past this machine's own loopback.
export function LocalModelEditor({ provider, account, actions, environmentId, onDone }: { provider: Provider; account: ProviderAccount | null; actions: AccountActions; environmentId: string; onDone: () => void }) {
  const saved = account?.local;
  // The environment's name, since "this machine" read on a laptop managing another one means the laptop.
  const machineName = useActiveEnvironment().environment?.label ?? "this machine";
  const [url, setUrl] = useState(saved?.url ?? "");
  const [lan, setLan] = useState(saved?.lan ?? false);
  const [apiKey, setApiKey] = useState("");
  const [found, setFound] = useState<LocalDiscovery | null>(null);
  const [starting, setStarting] = useState(false);
  const [server, setServer] = useState<LocalServer | null>(null);
  const [model, setModel] = useState<string | null>(saved?.model ?? null);
  const [contextSize, setContextSize] = useState(String(saved?.contextSize ?? LOCAL_CONTEXT_DEFAULT));
  const [label, setLabel] = useState(account?.label ?? "");
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tested, setTested] = useState<{ readonly result: LocalTestResult } | { readonly error: string } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  // A server refused the key, or the lack of one: Key moves up beside the address.
  const [keyNeeded, setKeyNeeded] = useState(false);

  const address = url.trim().replace(/\/$/, "");
  const remote = address !== "" && !isLoopback(address);
  const kind: LocalServerKind | null = server?.kind ?? saved?.kind ?? null;
  const picked = server?.models.find((each) => each.id === model) ?? null;
  const contextMax = picked?.contextMax ?? MAX_CONTEXT;
  const context = Number.parseInt(contextSize, 10);
  const contextOk = Number.isInteger(context) && context >= LOCAL_CONTEXT_MIN && context <= contextMax;
  const key = apiKey.trim() === "" ? {} : { apiKey: apiKey.trim() };
  const known = account === null ? {} : { accountId: account.id };
  // A stored key goes only to the address it was saved for; the server holds to that too.
  const sameServer = saved !== undefined && URL.canParse(address) && new URL(address).origin === new URL(saved.url).origin;
  const machine: Machine | null = server?.machineMemoryBytes === undefined ? null : { name: machineName, memory: server.machineMemoryBytes, ci: server.ciMemoryBytes ?? 0 };
  const keyFirst = keyNeeded || apiKey !== "" || (account?.keyLast4 != null && sameServer);
  const ready = kind !== null && model !== null && contextOk && address !== "" && (!remote || lan) && (picked === null || picked.unusable === null);

  const run = <A,>(what: Busy, work: () => Promise<A>, then: (value: A) => void) => {
    setBusy(what);
    setProblem(null);
    void work().then(
      (value) => {
        setBusy(null);
        then(value);
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorText(error));
        if (refusedKey(error)) setKeyNeeded(true);
      },
    );
  };
  // Consent to send over the network, and a typed key, belong to one address: another clears both.
  const moveTo = (next: string) => {
    if (originOf(next) !== originOf(address)) {
      setLan(false);
      setApiKey("");
      setKeyNeeded(false);
    }
    setUrl(next);
  };
  // A server picked or connected: its best model is picked already, at the context it runs with.
  const choose = (next: LocalServer) => {
    setServer(next);
    moveTo(next.url);
    setTested(null);
    const keep = next.models.find((each) => each.id === model && each.unusable === null);
    const first = keep ?? bestModel(next.models, next.machineMemoryBytes === undefined ? null : { name: machineName, memory: next.machineMemoryBytes, ci: next.ciMemoryBytes ?? 0 });
    setModel(first?.id ?? null);
    if (first && !keep) setContextSize(String(first.contextRuns));
    if (first && (label === "" || label === labelFor(next, model ?? ""))) setLabel(labelFor(next, first.id));
  };
  const find = () =>
    run("find", () => runtime.run(environmentId, (client) => client["local.discover"]()), (result) => {
      setFound(result);
      const first = result.servers[0];
      if (first && server === null) choose(first);
    });
  const connect = () => run("connect", () => runtime.run(environmentId, (client) => client["local.inspect"]({ url: address, lan, ...key, ...known })), choose);
  const test = () => {
    if (kind === null || model === null) return;
    setTested(null);
    setBusy("test");
    void runtime.run(environmentId, (client) => client["local.test"]({ url: address, kind, model, contextSize: context, lan, ...key, ...known })).then(
      (result) => {
        setBusy(null);
        setTested({ result });
      },
      (error: unknown) => {
        setBusy(null);
        setTested({ error: errorText(error) });
      },
    );
  };
  const save = () => {
    if (kind === null || model === null) return;
    setBusy("save");
    void actions.save({ ...(account ? { id: account.id } : {}), driver: provider.driver, label: label.trim() || labelFor(server, model), model: null, ...key, local: { url: address, kind, model, contextSize: context, lan } }).then(onDone, () => setBusy(null));
  };
  const judged = tested !== null && "result" in tested ? testWords(tested.result) : null;
  const keyRow = (
    <SettingsRow
      title="Key"
      description={account?.keyLast4 && sameServer ? "Leave empty to keep the key it has." : account?.keyLast4 ? "The key goes only to the address it was saved for. Type it again for this one." : keyNeeded ? "This server wants a key. It's kept owner-only on the runner machine and never shown again." : "Only for a server that asks for one. Kept owner-only on the runner machine and never shown again."}
      control={<Input type="password" autoComplete="off" value={apiKey} onValueChange={setApiKey} placeholder={account?.keyLast4 && sameServer ? `••••••••${account.keyLast4}` : "None"} className="w-64" size="sm" font="mono" aria-label="Key" />}
    />
  );

  return (
    <SettingsSection
      title={account?.label ?? "Add a local model"}
      className="enter"
      headerAction={
        account ? (
          <Button type="button" size="icon-xs" variant="ghost-destructive" disabled={busy !== null} onClick={() => void actions.remove(account.id).then(onDone)} aria-label={`Remove ${account.label}`}>
            <Trash2Icon />
          </Button>
        ) : null
      }
    >
      {account ? (
        <SettingsRow
          title="Status"
          status={
            <span className="flex items-center gap-1.5">
              <StatusDot available={account.status.available} />
              {statusWords(account)} · {billingWords(account)}
              {!account.status.available && account.status.fix ? ` · ${account.status.fix}` : null}
            </span>
          }
        />
      ) : null}
      <SettingsRow
        title="Find a model server"
        description={`Ollama, LM Studio, llama.cpp or vLLM on ${machineName}, or at an address on your network.`}
        control={
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={find}>
            {busy === "find" ? "Finding" : "Find models"}
          </Button>
        }
      >
        {found ? (
          <div className="pb-2">
            {found.servers.map((each) => (
              <button key={each.url} type="button" onClick={() => choose(each)} className={cn("flex w-full min-w-0 items-center gap-2 rounded-sm py-1 text-left text-xs hover:bg-muted/25", server?.url === each.url ? "text-foreground" : "text-muted-foreground")}>
                <span className="font-medium text-foreground">{each.label}</span>
                <span className="truncate">
                  {each.url} · {each.models.length === 1 ? "1 model" : `${each.models.length} models`}
                </span>
              </button>
            ))}
            {found.silent.length > 0 ? (
              <button type="button" onClick={() => setStarting(!starting)} className="block py-1 text-left text-muted-foreground text-xs hover:text-foreground">
                {found.servers.length === 0 ? `Nothing answered on ${machineName}.` : `${named(found.silent.map((each) => each.label))} didn't answer on ${machineName}.`} How to start one
                <ChevronRightIcon className={cn("ms-1 inline size-3 align-[-2px] transition-transform", starting && "rotate-90")} aria-hidden />
              </button>
            ) : null}
            {starting
              ? found.silent.map((each) =>
                  each.command === undefined ? null : (
                    <div key={each.url} className="flex min-w-0 items-center gap-2 py-0.5 text-xs">
                      <span className="w-20 shrink-0 text-muted-foreground">{each.label}</span>
                      <code className="min-w-0 truncate font-mono text-foreground">{each.command}</code>
                      <MessageCopyButton text={each.command} label={`Copy ${each.label}'s command`} variant="ghost" size="icon-xs" />
                    </div>
                  ),
                )
              : null}
          </div>
        ) : null}
      </SettingsRow>
      <SettingsRow
        title="Address"
        description="Scheme, host and port."
        control={
          <>
            <Input
              value={url}
              onValueChange={(value) => {
                moveTo(value);
                setServer(null);
                setTested(null);
              }}
              placeholder="http://127.0.0.1:11434"
              // Locked while a server is asked, so a late answer can't bring back an address left behind.
              disabled={busy !== null}
              className="w-64"
              size="sm"
              font="mono"
              aria-label="Address"
            />
            <Button size="sm" variant="outline" disabled={busy !== null || address === "" || (remote && !lan)} onClick={connect}>
              {busy === "connect" ? "Connecting" : "Connect"}
            </Button>
          </>
        }
      />
      {remote ? (
        <SettingsRow
          title="Over your network"
          description="A thread sends its evidence, job and branch names and logs included, to this address. Over http anyone on that network can read it."
          control={
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={lan} onCheckedChange={setLan} aria-label="Send threads over my network" />
              Send threads there
            </label>
          }
        />
      ) : null}
      {keyFirst ? keyRow : null}
      {problem ? <p className="px-3 pb-2 text-warning text-xs [overflow-wrap:anywhere] sm:px-4">{problem}</p> : null}
      {server ? (
        <SettingsRow title="Pick a model" description={server.hidden > 0 ? `${server.hidden === 1 ? "1 cloud model" : `${server.hidden} cloud models`} hidden: ${server.hidden === 1 ? "it wouldn't" : "they wouldn't"} run on your machine.` : `${server.label} at ${server.url}.`}>
          <div className="pb-2">
            {server.models.length === 0 ? <p className="py-1 text-muted-foreground text-xs">This server has no models yet.</p> : null}
            {server.models.map((each) => {
              const why = whyNot(each);
              return (
                <button
                  key={each.id}
                  type="button"
                  disabled={why !== null}
                  onClick={() => {
                    setModel(each.id);
                    setContextSize(String(each.contextRuns));
                    setTested(null);
                    if (label === "" || label === labelFor(server, model ?? "")) setLabel(labelFor(server, each.id));
                  }}
                  className={cn("flex w-full items-start gap-2 rounded-sm px-1 py-1.5 text-left hover:bg-muted/25 disabled:cursor-not-allowed disabled:hover:bg-transparent", model === each.id && "bg-foreground/[0.06]")}
                >
                  <span className="flex h-5 w-4 shrink-0 items-center">{model === each.id ? <CheckIcon className="size-3.5" /> : null}</span>
                  <span className="min-w-0">
                    <span className={cn("block truncate font-mono text-xs", why === null ? "text-foreground" : "text-muted-foreground")}>{each.id}</span>
                    <span className="block text-muted-foreground text-xs">{why ?? modelFacts(each, machine, model === each.id && contextOk ? context : each.contextRuns)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </SettingsRow>
      ) : saved ? (
        <SettingsRow title="Model" description="Connect to pick another." control={<code className="text-muted-foreground text-xs">{saved.model}</code>} />
      ) : null}
      {model !== null ? (
        <>
          <SettingsRow
            title="Test and save"
            description="One real tool call on this model."
            status={tested === null ? null : judged !== null ? <span className={judged.works ? "text-foreground" : "text-warning"}>{judged.text}</span> : "error" in tested ? <span className="text-warning">{tested.error}</span> : null}
            control={
              <Button size="sm" variant="outline" disabled={busy !== null || !ready} onClick={test}>
                {busy === "test" ? "Testing" : "Test"}
              </Button>
            }
          />
          <SettingsRow title="Label" control={<Input value={label} onValueChange={setLabel} className="w-64" size="sm" aria-label="Label" />} />
          <button type="button" onClick={() => setMore(!more)} className="flex items-center gap-1 px-3 py-2 text-muted-foreground text-xs hover:text-foreground sm:px-4">
            More options
            <ChevronRightIcon className={cn("size-3 transition-transform", more && "rotate-90")} aria-hidden />
          </button>
          {more ? (
            <>
              <SettingsRow
                title="Context"
                description={`Tokens a turn may hold, its question, tools and answer together. At least ${LOCAL_CONTEXT_MIN.toLocaleString("en-US")}${picked?.contextMax ? `, up to ${picked.contextMax.toLocaleString("en-US")} on ${model}` : ""}.`}
                control={<Input type="number" value={contextSize} onValueChange={setContextSize} min={LOCAL_CONTEXT_MIN} max={contextMax} className="w-32" size="sm" font="mono" aria-label="Context" aria-invalid={!contextOk} />}
              />
              {keyFirst ? null : keyRow}
            </>
          ) : null}
        </>
      ) : null}
      <div className="flex justify-end gap-2 px-3 py-3 sm:px-4">
        <Button variant="ghost-muted" size="sm" disabled={busy === "save"} onClick={onDone}>
          Cancel
        </Button>
        {account && !account.isDefault ? (
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void actions.setDefault(account.id)}>
            Make default
          </Button>
        ) : null}
        <Button size="sm" disabled={busy !== null || !ready} onClick={save}>
          Save
        </Button>
      </div>
    </SettingsSection>
  );
}
