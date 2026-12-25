// GitHub answered with an error other than a rate limit. `detail` is GitHub's own message.
export class GitHubResponseError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, path: string, detail: string) {
    super(`GitHub returned ${status} for ${path}${detail ? `: ${detail}` : ""}`);
    this.name = "GitHubResponseError";
    this.status = status;
    this.detail = detail;
  }
}
