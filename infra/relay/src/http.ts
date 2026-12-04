// What every route answers with: JSON, never cached, and a refusal as a status with a short code,
// or a body of its own when a contract gives the refusal more fields.
export class Refusal extends Error {
  readonly status: number;
  readonly body: { readonly error: string };
  constructor(status: number, code: string, body?: { readonly error: string }) {
    super(code);
    this.status = status;
    this.body = body ?? { error: code };
  }
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
