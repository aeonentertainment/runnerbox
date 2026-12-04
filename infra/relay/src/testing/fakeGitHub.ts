// GitHub's API, as a stand-in behind the relay's injected fetch, plus every linked environment's
// tunnel. Users are keyed by their token; each lists the installations it sees, the orgs it
// administers, and the repositories it can push to or only read. Every request is recorded, and
// anything not for api.github.com is taken as a delivery to an environment.

export type FakeInstallation = { id: number; account: { login: string; id: number; type: "Organization" | "User" }; permissions: Record<string, string> };
export type FakeUser = { id: number; installations: number[]; admin: string[]; push: string[]; read: string[] };
export type FakeWorld = {
  installations: FakeInstallation[];
  repositories: Record<string, { id: number; private: boolean }>;
  users: Record<string, FakeUser>;
  // Old names of renamed repositories, which GitHub answers with a redirect to the new one.
  renamed?: Record<string, number>;
};

export type Recorded = { url: string; method: string; authorization: string | null; body: string };

export function fakeGitHub(world: FakeWorld) {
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
    const user = world.users[recorded.authorization?.replace(/^Bearer /, "") ?? ""];
    if (!user) return answer({ message: "Bad credentials" }, 401);
    const path = url.pathname;
    if (path === "/user") return answer({ id: user.id });
    if (path === "/user/installations") return answer({ installations: world.installations.filter((each) => user.installations.includes(each.id)) });
    const org = /^\/orgs\/([^/]+)\/actions\/runners$/.exec(path)?.[1];
    if (org) return user.admin.includes(org) ? answer({ total_count: 0, runners: [] }) : answer({ message: "Must be an org admin" }, 403);
    const fullName = /^\/repos\/([^/]+\/[^/]+)$/.exec(path)?.[1];
    const movedTo = fullName ? world.renamed?.[fullName] : undefined;
    if (movedTo) return new Response(null, { status: 301, headers: { location: `https://api.github.com/repositories/${movedTo}` } });
    const repository = fullName ? world.repositories[fullName] : undefined;
    if (fullName && repository && (!repository.private || user.push.includes(fullName) || user.read.includes(fullName))) {
      return answer({ id: repository.id, full_name: fullName, private: repository.private, permissions: { pull: true, push: user.push.includes(fullName) } });
    }
    return answer({ message: "Not Found" }, 404);
  };
  return { fetch, calls, deliveries, state };
}
