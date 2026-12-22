import { CheckIcon } from "lucide-react";
import type { PairTarget } from "../../hooks/usePairingField.ts";
import type { PairProgress } from "@runnerbox/client-runtime";
import { cn } from "../../lib/utils.ts";

type Step = { readonly done: string; readonly now: string; readonly seen: boolean };

// The steps a pairing goes through, each marked done only once the runtime reported it.
function stepsOf(target: PairTarget, seen: ReadonlyArray<PairProgress>): ReadonlyArray<Step> {
  const found = seen.find((progress) => progress.step === "found");
  const reach: Step = {
    done: found ? `Found runnerbox ${found.serverVersion}` : "",
    now: target.kind === "ssh" ? "Reaching the server through SSH" : `Reaching ${target.host}`,
    seen: found !== undefined,
  };
  const pair: Step = { done: "", now: "Pairing this app", seen: false };
  if (target.kind === "direct" || target.code !== null) return [reach, pair];
  const code: Step = { done: `Got a pairing code from ${target.name}`, now: `Asking ${target.name} for a pairing code`, seen: seen.some((progress) => progress.step === "code") };
  return [code, reach, pair];
}

// What a pairing has done and is doing. Nothing moves: a step changes once, when it's reported.
export function PairingProgress({ target, seen }: { target: PairTarget; seen: ReadonlyArray<PairProgress> }) {
  const steps = stepsOf(target, seen);
  const current = steps.findIndex((step) => !step.seen);
  return (
    <ol aria-label="Progress" className="flex flex-col gap-2.5 px-0.5">
      {steps.map((step, index) => (
        <li
          key={step.now}
          aria-current={index === current ? "step" : undefined}
          className={cn("grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-2.5", index > current && "text-muted-foreground")}
        >
          {step.seen ? (
            <CheckIcon aria-hidden className="size-4 text-success" />
          ) : (
            <span aria-hidden className={cn("size-3.5 justify-self-center rounded-full border-2", index === current ? "border-foreground" : "border-border")} />
          )}
          <span>{step.seen ? step.done : step.now}</span>
        </li>
      ))}
    </ol>
  );
}
