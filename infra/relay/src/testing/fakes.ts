import type { IdentityVerifier } from "../identity.ts";
import { RateLimited, type TunnelProvider, type TunnelStatus } from "../tunnels.ts";

// Clerk, as fixed maps from token to user: OAuth sign-ins, and the hosted web app's browser ones.
export const fakeIdentity = (users: Record<string, string>, browserUsers: Record<string, string> = {}): IdentityVerifier => ({
  verify: async (token) => (users[token] ? { userId: users[token], via: "oauth" } : browserUsers[token] ? { userId: browserUsers[token], via: "browser" } : null),
});

// Cloudflare, as tables of tunnels and DNS records and a record of what was asked. Every hostname
// routes to `target`, the local server. Tests set a tunnel's status and age, can make the next
// list rate-limited, can make the next `failProvisions` provisions, `failTokens` connector-token
// requests (after the DNS record is made) or `failReleases` releases fail, and can run something as
// provisioning starts, just after it made a tunnel, just before a release, or before the sweep's
// final status check. A second DNS record for a hostname is refused, and releasing what's already
// gone succeeds, as Cloudflare does.
export function fakeTunnels(target: () => string) {
  const calls: string[] = [];
  const tunnels = new Map<string, TunnelStatus>();
  // DNS records by ID, each with its hostname.
  const records = new Map<string, string>();
  let next = 0;
  const hooks: {
    beforeProvision?: (() => Promise<void>) | undefined;
    afterTunnel?: ((tunnelId: string) => Promise<void>) | undefined;
    beforeGet?: ((tunnelId: string) => Promise<void>) | undefined;
    beforeRelease?: ((tunnelId: string | null) => Promise<void>) | undefined;
    rateLimitLists?: boolean;
    failProvisions?: number;
    failTokens?: number;
    failReleases?: number;
  } = {};
  const provider: TunnelProvider = {
    baseUrlFor: () => target(),
    async provision({ name, hostname, origin, existing, onTunnel, onDnsRecord }) {
      await hooks.beforeProvision?.();
      if ((hooks.failProvisions ?? 0) > 0) {
        hooks.failProvisions = (hooks.failProvisions ?? 0) - 1;
        calls.push(`provision ${hostname} failed`);
        throw new Error("fake Cloudflare failure");
      }
      let tunnelId = existing.tunnelId;
      if (!tunnelId) {
        tunnelId = `tunnel-${++next}`;
        tunnels.set(tunnelId, { id: tunnelId, name, status: "healthy", createdAt: new Date().toISOString(), connsInactiveAt: null });
        await onTunnel(tunnelId);
        await hooks.afterTunnel?.(tunnelId);
      }
      calls.push(`provision ${tunnelId} ${hostname} -> ${origin.host}:${origin.port}${existing.dnsRecordId && !existing.tunnelId ? " (dns repointed)" : ""}`);
      let dnsRecordId = existing.dnsRecordId;
      if (!dnsRecordId) {
        if ([...records.values()].includes(hostname)) throw new Error(`fake Cloudflare: a record for ${hostname} already exists`);
        dnsRecordId = `dns-${tunnelId}`;
        records.set(dnsRecordId, hostname);
        await onDnsRecord(dnsRecordId);
      }
      if ((hooks.failTokens ?? 0) > 0) {
        hooks.failTokens = (hooks.failTokens ?? 0) - 1;
        throw new Error("fake Cloudflare failure");
      }
      return { tunnelId, dnsRecordId, connectorToken: `connector-token-for-${tunnelId}` };
    },
    async release({ tunnelId, dnsRecordId }) {
      await hooks.beforeRelease?.(tunnelId);
      if ((hooks.failReleases ?? 0) > 0) {
        hooks.failReleases = (hooks.failReleases ?? 0) - 1;
        calls.push(`release ${tunnelId} failed`);
        throw new Error("fake Cloudflare failure");
      }
      calls.push(`release ${tunnelId}${dnsRecordId ? ` and ${dnsRecordId}` : ""}`);
      if (tunnelId) tunnels.delete(tunnelId);
      if (dnsRecordId) records.delete(dnsRecordId);
    },
    async list({ status, namePrefix }) {
      if (hooks.rateLimitLists) throw new RateLimited("fake rate limit");
      calls.push(`list ${status}`);
      const matching = [...tunnels.values()].filter((tunnel) => tunnel.status === status && tunnel.name.startsWith(namePrefix));
      return { tunnels: matching, totalCount: matching.length };
    },
    async get(tunnelId) {
      await hooks.beforeGet?.(tunnelId);
      return tunnels.get(tunnelId) ?? null;
    },
  };
  // Marks a tunnel down since `minutesAgo`, as Cloudflare reports one whose connector went away.
  const goDown = (tunnelId: string, minutesAgo: number) => {
    const tunnel = tunnels.get(tunnelId);
    if (tunnel) tunnels.set(tunnelId, { ...tunnel, status: "down", connsInactiveAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
  };
  return { provider, calls, tunnels, records, hooks, goDown };
}
