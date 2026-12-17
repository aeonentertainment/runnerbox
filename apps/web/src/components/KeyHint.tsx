import { Kbd } from "./ui/kbd.tsx";

// The key that presses a button, inside it, where there's a keyboard.
export const KeyHint = ({ children }: { children: string }) => <Kbd className="-me-1 h-4 min-w-4 bg-current/10 text-[10px] text-current pointer-coarse:hidden">{children}</Kbd>;
