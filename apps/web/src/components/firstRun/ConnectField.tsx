import { ArrowUpIcon, XIcon } from "lucide-react";
import type { PairingField } from "../../hooks/usePairingField.ts";
import { type InputRules, inputHint } from "../../lib/firstRunInput.ts";
import { cn } from "../../lib/utils.ts";
import { Button } from "../ui/button.tsx";
import { PairingProgress } from "./PairingProgress.tsx";
import { SshOptions } from "./SshOptions.tsx";

// The field and the line under it while it's being typed in: what the text is taken for, or for
// a pairing link the host it pairs with in full, wrapping rather than cut, so a long lookalike name
// can't hide its end.
function Hint({ field }: { field: PairingField }) {
  const { phase, input } = field;
  if (phase.kind === "connecting") {
    const { target } = phase;
    if (target.kind === "ssh") return <>{target.code === null ? inputHint({ kind: "ssh", host: target.route.host, name: target.name, sshPort: target.route.sshPort }) : `SSH host, with the pairing code you gave.`}</>;
    return <>{target.by === "this-machine" ? inputHint({ kind: "code", code: target.code }) : `Address. Pairing with the code ${target.host} printed.`}</>;
  }
  if (phase.kind === "code") {
    if (phase.fromLink) return <LinkHint host={phase.host} />;
    return <>{phase.by === "this-machine" ? "The pairing code runnerbox serve printed on this machine." : `The pairing code ${phase.host} printed. Escape goes back.`}</>;
  }
  if (input.kind === "link") return <LinkHint host={input.host} />;
  return <>{inputHint(input)}</>;
}

function LinkHint({ host }: { host: string }) {
  return (
    <>
      Pairing link. Press Enter to pair with <span className="break-all font-mono text-foreground">{host}</span>
    </>
  );
}

const placeholderFor = (rules: InputRules) => (rules.hosted ? "https://example.com" : rules.ssh ? "example, an address, or a pairing code" : "An address, or a pairing code");

// The one field: whatever the person has, read as they type, paired on Enter. While pairing, it
// holds what it's pairing with, its button cancels while cancelling is still possible, and the
// steps show under it.
export function ConnectField({ field, rules }: { field: PairingField; rules: InputRules }) {
  const { phase, failure } = field;
  const connecting = phase.kind === "connecting" ? phase : null;
  const shown = connecting === null ? field.text : connecting.target.kind === "ssh" ? connecting.target.route.host : connecting.target.host;
  const ready = phase.kind === "code" ? field.text.trim() !== "" : ["ssh", "address", "code", "link"].includes(field.input.kind);
  const label = phase.kind === "code" ? `Pairing code for ${phase.host}` : rules.hosted ? "Server address" : rules.ssh ? "SSH host, address or pairing code" : "Address or pairing code";
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        field.commit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        field.cancel();
      }}
    >
      <div
        className={cn(
          "flex min-h-12.5 items-center gap-2 rounded-2xl border border-input bg-card py-1.5 pr-1.5 pl-1.5 ring-ring/24 transition-shadow",
          "has-focus-visible:border-ring has-focus-visible:ring-[3px]",
        )}
      >
        <input
          // The page is for this one field, so it has focus from the start, and again on each step.
          autoFocus
          key={phase.kind === "code" ? "code" : "text"}
          data-first-run-nav
          aria-label={label}
          aria-describedby="first-run-hint"
          aria-invalid={failure !== null ? true : undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          readOnly={connecting !== null}
          className={cn("h-9 min-w-0 flex-1 bg-transparent px-2.5 text-[15px] outline-none placeholder:text-placeholder", phase.kind === "code" && "font-mono")}
          value={shown}
          placeholder={phase.kind === "code" ? "XXXXX-XXXXX-XXXXX-XXXXX" : placeholderFor(rules)}
          onChange={(event) => field.setText(event.target.value)}
        />
        {connecting === null ? (
          <Button type="submit" size="icon" variant={ready ? "default" : "secondary"} aria-label="Connect" className="rounded-xl">
            <ArrowUpIcon />
          </Button>
        ) : connecting.cancellable ? (
          <Button type="button" size="icon" variant="secondary" aria-label="Cancel" className="rounded-xl" onClick={field.cancel}>
            <XIcon />
          </Button>
        ) : null}
      </div>
      <p id="first-run-hint" aria-live="polite" className="min-h-5 px-1 text-muted-foreground">
        <Hint field={field} />
      </p>
      {failure ? (
        <div role="alert" className="flex flex-col gap-1 px-1">
          <p className="text-destructive">{failure.message}</p>
          {failure.detail ? <p className="break-words font-mono text-muted-foreground text-xs">{failure.detail}</p> : null}
        </div>
      ) : null}
      {connecting ? <PairingProgress target={connecting.target} seen={connecting.seen} /> : <SshOptions field={field} />}
    </form>
  );
}
