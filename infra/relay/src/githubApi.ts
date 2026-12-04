import * as Schema from "effect/Schema";
import { Refusal } from "./http.ts";

// Requests to api.github.com, the only host a GitHub token given to the relay is ever sent to. No
// redirect is followed, so a token can't be bounced elsewhere, and nothing here keeps or logs one.

const API = "https://api.github.com";
const TIMEOUT_MS = 10_000;

export type GitHubRequest = (path: string, token: string, init?: { method?: "GET" | "POST"; body?: unknown }) => Promise<Response>;

// GitHub down, slow or answering 5xx is the relay's 502, whatever was asked.
export function githubApi(doFetch: typeof fetch): GitHubRequest {
  return async (path, token, init = {}) => {
    const response = await doFetch(`${API}${path}`, {
      method: init.method ?? "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "runnerbox-relay",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }).catch(() => {
      throw new Refusal(502, "github_unavailable");
    });
    if (response.status >= 500) throw new Refusal(502, "github_unavailable");
    return response;
  };
}

// A 2xx answer read as `schema`. GitHub answering something else is treated as GitHub being down.
export async function readAnswer<S extends Schema.Top & { readonly DecodingServices: never }>(response: Response, schema: S): Promise<S["Type"]> {
  const decoded = Schema.decodeUnknownOption(schema)(await response.json().catch(() => null));
  if (decoded._tag === "None") throw new Refusal(502, "github_unavailable");
  return decoded.value;
}

export const repositoryPath = (fullName: string) => `/repos/${fullName.split("/").map(encodeURIComponent).join("/")}`;
