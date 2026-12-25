import { ConnectionError, type SshRoute } from "@runnerbox/client-runtime";
import { pairableAddress } from "@runnerbox/contracts";
import { useState } from "react";
import { useLocalNetworkWait } from "../hooks/useLocalNetworkWait.ts";
import { type Failure, sshPairingFailure } from "../lib/pairingFailure.ts";
import { parseUrl } from "../lib/parseUrl.ts";
import { type FailedTry, standingFailure } from "../lib/standingFailure.ts";
import { clearPendingPairing, pendingPairing } from "../pairingLink.ts";
import { platformKind } from "../platform.ts";
import { runtime } from "../runtime.ts";
import { FailureText } from "./FailureText.tsx";
import { LocalNetworkBlocked } from "./LocalNetworkBlocked.tsx";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import { CatalogProblem } from "./CatalogProblem.tsx";

// The hosted app's page is served over HTTPS, so it reaches a server at an HTTPS address. A server
// on this machine's loopback may work too, as the browser allows.
const HOSTED = platformKind === "hosted";

// Pairs this app with a server by address, or over SSH where the desktop app can run ssh: the
// dialog in Settings. The first-run page has its own one field.
export function PairForm({ onPaired }: { onPaired: (environmentId: string) => void }) {
  const [mode, setMode] = useState<"direct" | "ssh">("direct");
  const [url, setUrl] = useState(() => pendingPairing()?.address ?? (HOSTED ? "" : "http://127.0.0.1:4517"));
  const [host, setHost] = useState("");
  const [sshPort, setSshPort] = useState("");
  const [remotePort, setRemotePort] = useState("4517");
  const [serverCommand, setServerCommand] = useState("node ~/runnerbox/runnerbox.js");
  const [code, setCode] = useState(() => pendingPairing()?.code ?? "");
  const form = { mode, url, host, sshPort, remotePort, serverCommand, code };
  // An SSH failure shows in full under the form, any other as one line beside the button.
  const [failed, setFailed] = useState<FailedTry<typeof form, { readonly error: string } | { readonly ssh: Failure }> | null>(null);
  const failure = standingFailure(failed, form);
  // The form holds still while pairing, so a failure always lands under what was tried.
  const [busy, setBusy] = useState(false);
  // Filled in from a link, the server it pairs with is spelled out in full, wrapping rather than
  // cut, so a long lookalike name can't hide its end.
  const fromLink = pendingPairing() !== null;
  const linkedHost = parseUrl(url.trim())?.host ?? url;

  const sshFailure = failure !== null && "ssh" in failure ? failure.ssh : null;
  // Pairs again, once, with what the form still holds, when the machine macOS kept ssh from answers.
  const localNetwork = useLocalNetworkWait(sshFailure, () => void pair());

  function submit(event: React.FormEvent) {
    event.preventDefault();
    void pair();
  }

  async function pair() {
    setFailed(null);
    // The hosted page can reach only what its CSP lets it, so say so rather than fail to connect.
    if (HOSTED && mode === "direct" && pairableAddress(url) === null) {
      setFailed({ form, why: { error: "Use the server's address alone: https://, or http:// to 127.0.0.1 or localhost on this machine, with nothing after the host." } });
      return;
    }
    setBusy(true);
    const label = HOSTED ? "web app" : "desktop";
    const route: SshRoute = { kind: "ssh", host: host.trim(), sshPort: sshPort ? Number(sshPort) : null, remotePort: Number(remotePort), serverCommand: serverCommand.trim() };
    const paired = mode === "direct" ? runtime.pairDirect(url.trim(), code.trim(), label) : runtime.pairSsh(route, code.trim() || null, label);
    await paired.then(
      (saved) => {
        clearPendingPairing();
        setCode("");
        onPaired(saved.environmentId);
      },
      (cause: unknown) => {
        // ssh's own failures, fetching the code or opening the forward, read as main decided them.
        const fromSsh = mode === "ssh" && (!(cause instanceof ConnectionError) || cause.reason === "tunnel_failed");
        if (fromSsh) return setFailed({ form, why: { ssh: sshPairingFailure(route.host, route, cause, !(cause instanceof ConnectionError) && code.trim() === "") } });
        setFailed({ form, why: { error: cause instanceof Error ? cause.message : "Pairing failed." } });
      },
    );
    setBusy(false);
  }

  return (
    <form onSubmit={submit}>
      {runtime.canUseSsh ? (
        <div className="flex gap-4 pb-2">
          <Button size="sm" disabled={busy} variant={mode === "direct" ? "secondary" : "ghost-muted"} onClick={() => setMode("direct")}>By address</Button>
          <Button size="sm" disabled={busy} variant={mode === "ssh" ? "secondary" : "ghost-muted"} onClick={() => setMode("ssh")}>Over SSH</Button>
        </div>
      ) : null}
      <div className="grid max-w-xl grid-cols-[9rem_1fr] items-center gap-x-3 gap-y-1.5">
        {mode === "direct" ? (
          <>
            <label htmlFor="url" className="text-muted-foreground">Server address</label>
            <Input id="url" value={url} readOnly={busy} placeholder={HOSTED ? "https://example.com" : undefined} onChange={(event) => setUrl(event.target.value)} />
            {fromLink ? (
              <>
                <span className="text-muted-foreground">Pairs with</span>
                <span className="break-all font-mono text-foreground">{linkedHost}</span>
              </>
            ) : null}
            {HOSTED ? (
              <>
                <span />
                <span className="text-muted-foreground">An HTTPS address, such as from tailscale serve. On this machine, the desktop app works best.</span>
              </>
            ) : null}
          </>
        ) : (
          <>
            <label htmlFor="host" className="text-muted-foreground">SSH host</label>
            <Input id="host" value={host} readOnly={busy} placeholder="example, or user@example" onChange={(event) => setHost(event.target.value)} />
            <label htmlFor="sshPort" className="text-muted-foreground">SSH port</label>
            <Input id="sshPort" value={sshPort} readOnly={busy} placeholder="from ~/.ssh/config, or 22" onChange={(event) => setSshPort(event.target.value)} />
            <label htmlFor="remotePort" className="text-muted-foreground">Server port there</label>
            <Input id="remotePort" value={remotePort} readOnly={busy} onChange={(event) => setRemotePort(event.target.value)} />
            <label htmlFor="serverCommand" className="text-muted-foreground">Server command</label>
            <Input id="serverCommand" value={serverCommand} readOnly={busy} onChange={(event) => setServerCommand(event.target.value)} />
          </>
        )}
        <label htmlFor="code" className="text-muted-foreground">Pairing code</label>
        <Input id="code" font="mono" value={code} readOnly={busy} placeholder={mode === "ssh" ? "leave empty to fetch one over SSH" : "XXXXX-XXXXX-XXXXX-XXXXX"} onChange={(event) => setCode(event.target.value)} />
        <span />
        <div className="flex items-center gap-3 pt-1">
          <Button type="submit" disabled={busy}>{busy ? "Pairing" : "Pair"}</Button>
          {failure !== null && "error" in failure ? <span className="text-destructive">{failure.error}</span> : null}
        </div>
      </div>
      <CatalogProblem className="max-w-xl pt-3" />
      {sshFailure?.localNetwork ? (
        <LocalNetworkBlocked failure={sshFailure} wait={localNetwork} className="max-w-xl pt-3" />
      ) : sshFailure ? (
        <FailureText failure={sshFailure} className="max-w-xl pt-3" />
      ) : null}
    </form>
  );
}
