import { useNavigate, useSearch } from "@tanstack/react-router";
import { parseSearch, type RootSearch } from "../lib/search.ts";

// The running job whose dialog is open, by GitHub's id. It lives in the URL, so a reload or a
// pasted link opens the same dialog, and Back closes it.
export function useOpenJob() {
  const { job: jobId } = parseSearch(useSearch({ strict: false }));
  const navigate = useNavigate();
  const open = (next: number | undefined) => void navigate({ to: ".", search: (previous: RootSearch) => ({ ...previous, job: next }) });
  return { jobId, open };
}
