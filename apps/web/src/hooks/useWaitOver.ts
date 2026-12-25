import { useEffect, useState } from "react";

// Whether `ms` have passed since `key` last changed, for a page that stops waiting on a slow answer.
export function useWaitOver(ms: number, key: string) {
  const [over, setOver] = useState<{ readonly key: string; readonly over: boolean }>({ key, over: false });
  useEffect(() => {
    const timer = setTimeout(() => setOver({ key, over: true }), ms);
    return () => clearTimeout(timer);
  }, [ms, key]);
  return over.key === key && over.over;
}
