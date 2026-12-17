import { ALL_SCOPES, type AuthScope, type PairingCode, WIDENED_BY_ACCESS_WRITE } from "@runnerbox/contracts";
import { Plus } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { ACCESS_PRESETS } from "../../lib/accessPresets.ts";
import { SCOPE_WORDS } from "../../lib/vocabulary.ts";
import { runtime } from "../../runtime.ts";
import { CommandToCopy } from "../CommandToCopy.tsx";
import { Button } from "../ui/button.tsx";
import { Checkbox } from "../ui/checkbox.tsx";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog.tsx";
import { Radio, RadioGroup } from "../ui/radio-group.tsx";

const CHOOSE = "choose";

// Makes a pairing code in two steps: what it gives, from a preset or one permission at a time, then
// the code itself. Closing the dialog forgets both, so the next code starts from the narrowest.
// `onWaiting` runs every few seconds while the code waits to be used, and on closing, so the list
// behind shows the new device without waiting for its own next look.
export function NewPairingCode({ environmentId, label, onWaiting }: { environmentId: string; label: string; onWaiting: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) onWaiting();
      }}
    >
      <DialogTrigger render={<Button size="sm" />}>
        <Plus /> Pair a device
      </DialogTrigger>
      <DialogPopup className="max-w-lg">{open ? <Steps environmentId={environmentId} label={label} onWaiting={onWaiting} /> : null}</DialogPopup>
    </Dialog>
  );
}

function Steps({ environmentId, label, onWaiting }: { environmentId: string; label: string; onWaiting: () => void }) {
  const id = useId();
  const [preset, setPreset] = useState<string>(ACCESS_PRESETS[0].id);
  const [chosen, setChosen] = useState<ReadonlySet<AuthScope>>(new Set(ACCESS_PRESETS[0].scopes));
  const [code, setCode] = useState<PairingCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const look = useEffectEvent(onWaiting);
  const waiting = code !== null;
  // Another device uses the code, so only asking the server says when.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => look(), 3_000);
    return () => clearInterval(timer);
  }, [waiting]);
  const scopes = ACCESS_PRESETS.find((each) => each.id === preset)?.scopes ?? [...chosen];
  const make = () => {
    setError(null);
    runtime.run(environmentId, (client) => client["access.createPairingCode"]({ scopes: [...scopes] })).then(setCode, (cause: unknown) => setError(cause instanceof Error ? cause.message : "That didn't work."));
  };
  if (code) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Enter this code on the other device</DialogTitle>
          <DialogDescription>
            It pairs one device with {label}, once, until {new Date(code.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Anyone who has it can use it, so don't post it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="enter">
          <CommandToCopy command={code.code} name="the pairing code" />
        </DialogPanel>
      </>
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Pair a device with {label}</DialogTitle>
        <DialogDescription>Pick what it may do. You can revoke it at any time.</DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-5">
        <RadioGroup value={preset} onValueChange={(value) => setPreset(String(value))} aria-label="What it may do" className="gap-1">
          {[...ACCESS_PRESETS, { id: CHOOSE, label: "Choose permissions", says: "" }].map((each) => (
            <label key={each.id} htmlFor={`${id}-${each.id}`} className="flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2 hover:bg-accent has-data-checked:bg-accent">
              <Radio id={`${id}-${each.id}`} value={each.id} className="mt-0.5" />
              <span className="flex flex-col">
                <span className="font-medium">{each.label}</span>
                {each.says ? <span className="text-muted-foreground text-xs">{each.says}</span> : null}
              </span>
            </label>
          ))}
        </RadioGroup>
        {preset === CHOOSE ? (
          <div className="enter flex flex-col gap-2 px-3" role="group" aria-label="Permissions">
            {ALL_SCOPES.map((scope) => {
              // The server gives these to any code that manages access, so they can't be left out of one.
              const implied = chosen.has("access:write") && WIDENED_BY_ACCESS_WRITE.includes(scope);
              return (
                <label key={scope} className="flex cursor-pointer items-center gap-3 first-letter:uppercase">
                  <Checkbox
                    checked={implied || chosen.has(scope)}
                    disabled={implied}
                    onCheckedChange={(on) => setChosen(new Set(on ? [...chosen, scope] : [...chosen].filter((each) => each !== scope)))}
                  />
                  <span className="first-letter:uppercase">{SCOPE_WORDS[scope]}</span>
                </label>
              );
            })}
          </div>
        ) : null}
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={scopes.length === 0} onClick={make}>
            Make a code
          </Button>
          {error ? <span className="text-destructive text-xs">{error}</span> : null}
        </div>
      </DialogPanel>
    </>
  );
}
