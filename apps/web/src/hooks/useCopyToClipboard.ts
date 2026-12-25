// A stand-in of runnerbox's, not T3 Code's file: what the copied toast and copy button use to copy
// text, in the same shape as theirs, without the rich clipboard formats their composer needs.
import { useEffect, useRef, useState } from "react";
import { clipboardWriter } from "../lib/clipboardWriter.ts";
import { platform } from "../platform.ts";

const writeClipboard = clipboardWriter(platform, globalThis.navigator?.clipboard);
// False where the page can't copy at all, so a button that only copies can hide.
export const CAN_COPY = writeClipboard !== undefined;

export function useCopyToClipboard<TContext = void>({
  timeout = 2000,
  onError,
}: { timeout?: number; target?: string; onError?: (error: Error) => void; extraFlavors?: Readonly<Record<string, string>> } = {}) {
  const [isCopied, setIsCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  // Resolves to whether the text was written, for a caller that says which thing it copied.
  const copyToClipboard = (value: string, _context: TContext) => {
    const written = writeClipboard ? writeClipboard(value) : Promise.reject(new Error("This page can't use the clipboard."));
    return written.then(
      () => {
        if (timer.current) clearTimeout(timer.current);
        setIsCopied(true);
        timer.current = setTimeout(() => setIsCopied(false), timeout);
        return true;
      },
      (cause: unknown) => {
        onError?.(cause instanceof Error ? cause : new Error(String(cause)));
        return false;
      },
    );
  };
  return { copyToClipboard, isCopied };
}
