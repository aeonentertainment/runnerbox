import { ArrowUpIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";
import type { PairingField } from "../../hooks/usePairingField.ts";
import { type InputRules, inputHint, sshHint } from "../../lib/firstRunInput.ts";
import { cn } from "../../lib/utils.ts";
import { CommandToCopy } from "../CommandToCopy.tsx";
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
    if (target.kind === "ssh") return <>{sshHint(target.name, target.route.sshPort, target.code !== null)}</>;
    return <>{target.by === "this-machine" ? "Pairing code. The app pairs with the server on this machine." : `Address. Pairing with the code ${target.host} printed.`}</>;
  }
  if (phase.kind === "code") {
    if (phase.fromLink) return <LinkHint host={phase.host} />;
    return <>{phase.by === "this-machine" ? "The pairing code runnerbox serve printed on this machine." : `The pairing code ${phase.host} printed. Escape goes back.`}</>;
  }
  if (input.kind === "link") return <LinkHint host={input.host} />;
  // An SSH host names the port its pairing will really use, the options' where they apply.
  if (input.kind === "ssh" && field.plan !== null) return <>{"problem" in field.plan ? field.plan.problem : sshHint(input.name, field.plan.route.sshPort, field.plan.code !== null)}</>;
  if ((input.kind === "code" || input.kind === "not-code") && input.orHost !== null) {
    return <OrHost field={field} host={input.orHost} hint={inputHint(input)} instead={input.kind === "code"} />;
  }
  return <>{inputHint(input)}</>;
}

// A code, or nearly one, that could also be a host's name: which reading the field took, or why it
// took none, and the SSH reading as a press of its own.
function OrHost({ field, host, hint, instead }: { field: PairingField; host: string; hint: string | null; instead: boolean }) {
  return (
    <>
      {hint}{" "}
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-foreground underline decoration-foreground/30 underline-offset-3 sm:h-auto" onClick={() => field.useAsHost(host)}>
        Connect to {host} over SSH{instead ? " instead" : ""}
      </Button>
    </>
  );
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
  const input = useRef<HTMLInputElement>(null);
  // Escape cancels however the pairing started: a found row's button goes when the list does, so
  // it's heard on the window, not only in the form.
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    field.cancel();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => escape(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The field takes focus at each step and after each failure, so it's never left on a row's button
  // that has gone, or on the page.
  useEffect(() => input.current?.focus({ preventScroll: true }), [phase.kind, failure]);
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        field.commit();
      }}
    >
      <div
        className={cn(
          "flex min-h-12.5 items-center gap-2 rounded-2xl border border-input bg-card py-1.5 pr-1.5 pl-1.5 ring-ring/24 transition-shadow",
          "has-focus-visible:border-ring has-focus-visible:ring-[3px]",
        )}
      >
        <input
          ref={input}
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
          {failure.command ? <CommandToCopy command={failure.command} name="the command" oneLine /> : null}
          {failure.detail ? (
            failure.verbatim ? (
              // As a terminal shows it, so ssh's banner keeps its shape.
              <pre className="overflow-x-auto font-mono text-[11px] text-muted-foreground leading-snug">{failure.detail}</pre>
            ) : (
              <p className={cn("break-words text-muted-foreground text-xs", !failure.command && "font-mono")}>{failure.detail}</p>
            )
          ) : null}
        </div>
      ) : null}
      {connecting ? <PairingProgress target={connecting.target} seen={connecting.seen} /> : <SshOptions field={field} />}
    </form>
  );
}
