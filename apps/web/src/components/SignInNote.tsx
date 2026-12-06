// Under a Connect sign-in: what to do while the browser has it, or why the last one failed.
export function SignInNote({ busy, error }: { busy: boolean; error: string | null }) {
  if (busy) return <p className="text-muted-foreground">Finish signing in in your browser.</p>;
  return error ? <p className="text-destructive">{error}</p> : null;
}
