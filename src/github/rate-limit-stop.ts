// Thrown instead of making a request the rate limit can't spare, or when GitHub says to wait.
// What was read before it is kept, so a caller can still use it.
export class RateLimitStop extends Error {
  readonly until: Date;

  constructor(message: string, until: Date) {
    super(message);
    this.name = "RateLimitStop";
    this.until = until;
  }
}
