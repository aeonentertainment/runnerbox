import type { ReactNode } from "react";

// A section's title on Pull requests.
export const SectionLabel = ({ children }: { children: ReactNode }) => <div className="pt-3 pb-1 font-semibold text-foreground text-sm">{children}</div>;
