import { jwtVerify } from "jose";

// GitHub's API, as a stand-in behind the relay's injected fetch, plus every linked environment's
// tunnel. Users are keyed by their token; each lists the installations it sees, the orgs it
// administers, and the repositories it can push to or only read. The App, when given, takes only
// JWTs its public key verifies, issued by its client ID for at most ten minutes, and grants only
// the permissions it holds. Every request is recorded, and anything not for api.github.com is taken
// as a delivery to an environment.

export type FakeInstallation = { id: number; account: { login: string; id: number; type: "Organization" | "User" }; permissions: Record<string, string> };
export type FakeUser = { id: number; installations: number[]; admin: string[]; push: string[]; read: string[] };
export type FakeApp = { clientId: string; publicKey: CryptoKey; installedOn: Record<string, number>; granted: string[] };
export type FakeWorld = {
  installations: FakeInstallation[];
  repositories: Record<string, { id: number; private: boolean; archived?: boolean }>;
  users: Record<string, FakeUser>;
  // Old names of renamed repositories, which GitHub answers with a redirect to the new one.
  renamed?: Record<string, number>;
  app?: FakeApp;
};

export type Recorded = { url: string; method: string; authorization: string | null; body: string };

export const PASS_TOKEN_PREFIX = "ghs_fake_installation_token_";

export function fakeGitHub(world: FakeWorld, now: () => number = Date.now) {
  const calls: Recorded[] = [];
  const deliveries: Recorded[] = [];
  const state = { environmentStatus: 200 };

  const answer = (body: unknown, status = 200) => Response.json(body, { status });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const recorded = { url: url.href, method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("authorization"), body: typeof init?.body === "string" ? init.body : "" };
    if (url.origin !== "https://api.github.com") {
      deliveries.push(recorded);
      return new Response("{}", { status: state.environmentStatus });
    }
    calls.push(recorded);
    const bearer = recorded.authorization?.replace(/^Bearer /, "") ?? "";
    const path = url.pathname;

    const installedOn = /^\/repos\/([^/]+\/[^/]+)\/installation$/.exec(path)?.[1];
    const minting = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path)?.[1];
    if (installedOn || minting) {
      const app = world.app;
      const verified = app
        ? await jwtVerify(bearer, app.publicKey, { algorithms: ["RS256"], issuer: app.clientId, currentDate: new Date(now()) }).catch(() => null)
        : null;
      const { iat = 0, exp = Infinity } = verified?.payload ?? {};
      if (!app || !verified || exp - iat > 600) return answer({ message: "A JSON web token could not be decoded" }, 401);
      if (installedOn) return installedOn in app.installedOn ? answer({ id: app.installedOn[installedOn] }) : answer({ message: "Not Found" }, 404);
      const asked = JSON.parse(recorded.body) as { repository_ids?: number[]; permissions: Record<string, string> };
      if (Object.keys(asked.permissions).some((permission) => !app.granted.includes(permission))) return answer({ message: "The permissions requested are not granted to this installation." }, 422);
      // Each repository asked for must be one this installation covers.
      const covered = Object.entries(world.repositories).filter(([name]) => app.installedOn[name] === Number(minting)).map(([, each]) => each.id);
      if (!asked.repository_ids?.length || asked.repository_ids.some((id) => !covered.includes(id))) return answer({ message: "There is at least one repository that does not exist or is not accessible to the parent installation." }, 422);
      return answer({ token: `${PASS_TOKEN_PREFIX}${minting}`, expires_at: new Date(now() + 3_600_000).toISOString() }, 201);
    }

    const user = world.users[bearer];
    if (!user) return answer({ message: "Bad credentials" }, 401);
    if (path === "/user") return answer({ id: user.id });
    if (path === "/user/installations") return answer({ installations: world.installations.filter((each) => user.installations.includes(each.id)) });
    const org = /^\/orgs\/([^/]+)\/actions\/runners$/.exec(path)?.[1];
    if (org) return user.admin.includes(org) ? answer({ total_count: 0, runners: [] }) : answer({ message: "Must be an org admin" }, 403);
    const fullName = /^\/repos\/([^/]+\/[^/]+)$/.exec(path)?.[1];
    const movedTo = fullName ? world.renamed?.[fullName] : undefined;
    if (movedTo) return new Response(null, { status: 301, headers: { location: `https://api.github.com/repositories/${movedTo}` } });
    const repository = fullName ? world.repositories[fullName] : undefined;
    if (fullName && repository && (!repository.private || user.push.includes(fullName) || user.read.includes(fullName))) {
      return answer({ id: repository.id, full_name: fullName, private: repository.private, archived: repository.archived ?? false, disabled: false, permissions: { pull: true, push: user.push.includes(fullName) } });
    }
    return answer({ message: "Not Found" }, 404);
  };
  return { fetch, calls, deliveries, state };
}
