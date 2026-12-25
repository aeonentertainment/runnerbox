import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type LocalNetworkWait, type LocalNetworkWaitState, localNetworkWait } from "../lib/localNetworkWait.ts";
import type { Failure } from "../lib/pairingFailure.ts";
import { runtime } from "../runtime.ts";

const BLOCKED: LocalNetworkWaitState = { kind: "blocked" };

// The Local Network wait behind `failure`, while it stands: a new one for each failure, ended for
// good when it goes, as when the field changes or the screen leaves. `retry` runs at most once.
export function useLocalNetworkWait(failure: Failure | null, retry: () => void) {
  const [state, setState] = useState(BLOCKED);
  const wait = useRef<LocalNetworkWait | null>(null);
  const onRetry = useEffectEvent(retry);
  useEffect(() => {
    const bridge = runtime.localNetwork;
    const target = failure?.localNetwork;
    setState(BLOCKED);
    if (target === undefined || bridge === undefined) return;
    const made = localNetworkWait({ bridge, host: target.host, port: target.port, retry: () => onRetry(), onChange: setState });
    wait.current = made;
    const back = () => made.cameBack();
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("focus", back);
      made.end();
      if (wait.current === made) wait.current = null;
    };
  }, [failure]);
  return {
    state,
    press: () => wait.current?.press(),
    cancel: () => wait.current?.cancel(),
  };
}

export type LocalNetworkWaitView = ReturnType<typeof useLocalNetworkWait>;
