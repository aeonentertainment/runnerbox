import type { ReactNode } from "react";

// A title over a block of detail.
export const Heading = ({ children }: { children: ReactNode }) => <div className="pt-4 pb-1.5 font-semibold first:pt-0">{children}</div>;
