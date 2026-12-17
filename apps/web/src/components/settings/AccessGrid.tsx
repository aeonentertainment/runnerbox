import { type AuthScope, type PairingCode, RPC_METHODS, type SessionSummary, WIDENED_BY_ACCESS_WRITE } from "@runnerbox/contracts";
import { Check, Minus } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { formatAge } from "../../lib/format.ts";
import { SCOPE_WORDS } from "../../lib/vocabulary.ts";
import { runtime } from "../../runtime.ts";
import { CommandToCopy } from "../CommandToCopy.tsx";
import { Button } from "../ui/button.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.tsx";
import { RevokeSession } from "./RevokeSession.tsx";

// Reading first, then what acts, then managing access, which brings the rest with it.
const ROWS: ReadonlyArray<AuthScope> = ["history:read", "runners:read", "threads:operate", "threads:reproduce", "changes:approve", "reviews:configure", "access:write"];
const READING: ReadonlyArray<AuthScope> = ["history:read", "runners:read"];
// The names stay in view while many devices scroll past, and so does the new one's column.
const NAME = "sticky left-0 z-1 min-w-32 bg-background pl-0 text-left! font-normal whitespace-normal first-letter:uppercase";
const NEW = "sticky right-0 z-1 w-28 bg-card sm:w-40";

// What each paired device may do, a column each, ending in one for a new device: tick what it may
// do and make its code there. `onChanged` asks for the devices again, every few seconds while a code
// waits to be used, so the new column shows up as soon as it is.
export function AccessGrid({ environmentId, label, sessions, onChanged }: { environmentId: string; label: string; sessions: ReadonlyArray<SessionSummary>; onChanged: () => void }) {
  const [chosen, setChosen] = useState<ReadonlySet<AuthScope>>(new Set(READING));
  const [code, setCode] = useState<{ readonly made: PairingCode; readonly before: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const used = code !== null && sessions.length > code.before;
  const look = useEffectEvent(onChanged);
  const waiting = code !== null && !used;
  // Another device uses the code, so only asking the server says when.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => look(), 3_000);
    return () => clearInterval(timer);
  }, [waiting]);
  const choose = (scope: AuthScope, on: boolean) => {
    setCode(null);
    setChosen(new Set(on ? [...chosen, scope] : [...chosen].filter((each) => each !== scope)));
  };
  const make = () => {
    setError(null);
    runtime
      .run(environmentId, (client) => client[RPC_METHODS.accessCreatePairingCode]({ scopes: [...chosen] }))
      .then((made) => setCode({ made, before: sessions.length }), (cause: unknown) => setError(cause instanceof Error ? cause.message : "That didn't work."));
  };
  return (
    <div className="flex flex-col gap-5 px-3 sm:px-4">
      <Table className="text-[13px] [&_td]:text-center [&_th]:text-center">
        <TableHeader className="[&_tr]:border-0">
          <TableRow className="border-0 hover:bg-transparent [&_th]:h-auto [&_th]:pb-3 [&_th]:align-bottom">
            <TableHead className={NAME}>
              <span className="sr-only">Permission</span>
            </TableHead>
            {sessions.map((session) => (
              <TableHead key={session.id} scope="col" className="enter min-w-20 sm:min-w-28">
                <div className="font-semibold">{session.label}</div>
                {/* The page a browser paired from, as the server cleaned its Origin. */}
                <div className="font-normal text-muted-foreground text-xs">{session.current ? "this app" : session.audience === "mcp" ? "an agent" : session.origin}</div>
                <div className="font-normal text-muted-foreground text-xs">{session.current ? "now" : `seen ${formatAge(session.lastSeenAt ?? session.createdAt)} ago`}</div>
              </TableHead>
            ))}
            <TableHead scope="col" className={`${NEW} rounded-t-lg pt-3`}>
              <div className="font-semibold">New device</div>
              <div className="font-normal text-muted-foreground text-xs max-sm:sr-only">tick what it may do</div>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ROWS.map((scope) => {
            // The server gives these to any code that manages access, so they can't be left out of one.
            const implied = chosen.has("access:write") && WIDENED_BY_ACCESS_WRITE.includes(scope);
            return (
              <TableRow key={scope} className="border-0 hover:bg-transparent">
                <TableHead scope="row" className={NAME}>
                  {SCOPE_WORDS[scope]}
                </TableHead>
                {sessions.map((session) => (
                  <TableCell key={session.id}>
                    {session.scopes.includes(scope) ? <Check className="mx-auto size-4 text-success" aria-label="yes" /> : <Minus className="mx-auto size-4 text-muted-foreground/60" aria-label="no" />}
                  </TableCell>
                ))}
                <TableCell className={NEW}>
                  <Checkbox className="mx-auto" aria-label={`New device may ${SCOPE_WORDS[scope]}`} checked={implied || chosen.has(scope)} disabled={implied} onCheckedChange={(on) => choose(scope, on)} />
                </TableCell>
              </TableRow>
            );
          })}
          <TableRow className="border-0 hover:bg-transparent">
            <TableCell className={NAME} />
            {sessions.map((session) => (
              <TableCell key={session.id} className="py-3">
                {session.current ? null : <RevokeSession environmentId={environmentId} session={session} onRevoked={onChanged} />}
              </TableCell>
            ))}
            <TableCell className={`${NEW} rounded-b-lg py-3`}>
              <Button size="sm" disabled={chosen.size === 0} onClick={make}>
                Make a code
              </Button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <div aria-live="polite" className="ml-auto w-full max-w-md">
        {error ? <p className="text-destructive">{error}</p> : null}
        {used ? <p className="enter">Paired. It's in the grid now.</p> : null}
        {code && !used ? (
          <div className="enter flex flex-col gap-2">
            <CommandToCopy command={code.made.code} name="the pairing code" />
            <p className="text-muted-foreground text-xs">
              Enter it on the other device. It pairs one with {label}, once, until {new Date(code.made.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Anyone who has it can use it, so don't post it.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
