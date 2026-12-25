// A call GitHub refused, with how long it asked callers to wait before trying again, when it said.
export class GitHubRefused extends Error {
  readonly retryAfterMs: number | null;
  constructor(message: string, retryAfterMs: number | null) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

// How long a response's `Retry-After` asks for, in seconds or as a date, or null when it doesn't.
export function retryAfterMs(response: Response, now = Date.now()) {
  const value = response.headers.get("retry-after");
  if (value === null) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export const waitAsked = (error: unknown) => (error instanceof GitHubRefused ? error.retryAfterMs : null);
