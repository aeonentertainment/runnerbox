// A failed try: what the form held, and why it failed.
export type FailedTry<Form, Why> = { readonly form: Form; readonly why: Why };

// Why the last try failed, only while the form still holds what was tried, so a failure and the
// command it offers never stand under another host, port or way of connecting.
export function standingFailure<Form extends Readonly<Record<string, string>>, Why>(failed: FailedTry<Form, Why> | null, form: Form): Why | null {
  if (failed === null) return null;
  return Object.entries(form).every(([field, value]) => failed.form[field] === value) ? failed.why : null;
}
