import { useEffect, useRef } from "react";

// One of Clerk's components, mounted into a node of the page for as long as this shows.
export function ClerkMount({ mount, className }: { mount: (node: HTMLDivElement) => () => void; className?: string }) {
  const node = useRef<HTMLDivElement>(null);
  useEffect(() => (node.current ? mount(node.current) : undefined), [mount]);
  return <div ref={node} className={className} />;
}
