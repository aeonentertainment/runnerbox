import { pairableAddress } from "@runnerbox/contracts";
import { useState } from "react";
import { parseUrl } from "../lib/parseUrl.ts";
import { cn } from "../lib/utils.ts";
import { clearPendingPairing, pendingPairing } from "../pairingLink.ts";
import { platformKind } from "../platform.ts";
import { runtime } from "../runtime.ts";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

// The hosted app's page is served over HTTPS, so it reaches a server at an HTTPS address. A server
// on this machine's loopback may work too, as the browser allows.
const HOSTED = platformKind === "hosted";

// The dialog in Settings has room for the switch between address and SSH above the fields and for
// the hosted page's hint; the first-run page says that above the form, and switches with a link.
const LAYOUTS = {
  dialog: { address: "Server address", code: "Pairing code", labels: "grid-cols-[9rem_1fr] max-w-xl" },
  page: { address: "Address", code: "Code", labels: "grid-cols-[max-content_1fr] max-w-md" },
} as const;

// Pairs this app with a server by address, or over SSH where the desktop app can run ssh.
export function PairForm({ onPaired, layout = "dialog" }: { onPaired: (environmentId: string) => void; layout?: keyof typeof LAYOUTS }) {
  const shown = LAYOUTS[layout];
  const [mode, setMode] = useState<"direct" | "ssh">("direct");
  const [url, setUrl] = useState(() => pendingPairing()?.address ?? (HOSTED ? "" : "http://127.0.0.1:4517"));
  const [host, setHost] = useState("");
  const [sshPort, setSshPort] = useState("");
  const [remotePort, setRemotePort] = useState("4517");
  const [serverCommand, setServerCommand] = useState("node ~/runnerbox/runnerbox.js");
  const [code, setCode] = useState(() => pendingPairing()?.code ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Filled in from a link, the server it pairs with is spelled out in full, wrapping rather than
  // cut, so a long lookalike name can't hide its end.
  const fromLink = pendingPairing() !== null;
  const linkedHost = parseUrl(url.trim())?.host ?? url;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    // The hosted page can reach only what its CSP lets it, so say so rather than fail to connect.
    if (HOSTED && mode === "direct" && pairableAddress(url) === null) {
      setError("Use the server's address alone: https://, or http:// to 127.0.0.1 or localhost on this machine, with nothing after the host.");
      return;
    }
    setBusy(true);
    const label = HOSTED ? "web app" : "desktop";
    const paired =
      mode === "direct"
        ? runtime.pairDirect(url.trim(), code.trim(), label)
        : runtime.pairSsh(
            { kind: "ssh", host: host.trim(), sshPort: sshPort ? Number(sshPort) : null, remotePort: Number(remotePort), serverCommand: serverCommand.trim() },
            code.trim() || null,
            label,
          );
    await paired.then(
      (saved) => {
        clearPendingPairing();
        setCode("");
        onPaired(saved.environmentId);
      },
      (failure: unknown) => setError(failure instanceof Error ? failure.message : "Pairing failed."),
    );
    setBusy(false);
  }

  return (
    <form onSubmit={submit}>
      {runtime.canUseSsh && layout === "dialog" ? (
        <div className="flex gap-4 pb-2">
          <Button size="sm" variant={mode === "direct" ? "secondary" : "ghost-muted"} onClick={() => setMode("direct")}>By address</Button>
          <Button size="sm" variant={mode === "ssh" ? "secondary" : "ghost-muted"} onClick={() => setMode("ssh")}>Over SSH</Button>
        </div>
      ) : null}
      <div className={cn("grid items-center gap-x-3 gap-y-1.5", shown.labels)}>
        {mode === "direct" ? (
          <>
            <label htmlFor="url" className="text-muted-foreground">{shown.address}</label>
            <Input id="url" value={url} placeholder={HOSTED ? "https://example.com" : undefined} onChange={(event) => setUrl(event.target.value)} />
            {fromLink ? (
              <>
                <span className="text-muted-foreground">Pairs with</span>
                <span className="break-all font-mono text-foreground">{linkedHost}</span>
              </>
            ) : null}
            {HOSTED && layout === "dialog" ? (
              <>
                <span />
                <span className="text-muted-foreground">An HTTPS address, such as from tailscale serve. On this machine, the desktop app works best.</span>
              </>
            ) : null}
          </>
        ) : (
          <>
            <label htmlFor="host" className="text-muted-foreground">SSH host</label>
            <Input id="host" value={host} placeholder="example, or user@example" onChange={(event) => setHost(event.target.value)} />
            <label htmlFor="sshPort" className="text-muted-foreground">SSH port</label>
            <Input id="sshPort" value={sshPort} placeholder="from ~/.ssh/config, or 22" onChange={(event) => setSshPort(event.target.value)} />
            <label htmlFor="remotePort" className="text-muted-foreground">Server port there</label>
            <Input id="remotePort" value={remotePort} onChange={(event) => setRemotePort(event.target.value)} />
            <label htmlFor="serverCommand" className="text-muted-foreground">Server command</label>
            <Input id="serverCommand" value={serverCommand} onChange={(event) => setServerCommand(event.target.value)} />
          </>
        )}
        <label htmlFor="code" className="text-muted-foreground">{shown.code}</label>
        <Input id="code" font="mono" value={code} placeholder={mode === "ssh" ? "leave empty to fetch one over SSH" : "XXXXX-XXXXX-XXXXX-XXXXX"} onChange={(event) => setCode(event.target.value)} />
        <span />
        <div className="flex items-center gap-3 pt-1">
          <Button type="submit" disabled={busy}>{busy ? "Pairing" : "Pair"}</Button>
          {runtime.canUseSsh && layout === "page" ? (
            <Button type="button" variant="link" size="sm" className="px-0 text-muted-foreground" onClick={() => setMode(mode === "direct" ? "ssh" : "direct")}>
              {mode === "direct" ? "Over SSH instead" : "By address instead"}
            </Button>
          ) : null}
          {error ? <span className="text-destructive">{error}</span> : null}
        </div>
      </div>
    </form>
  );
}
