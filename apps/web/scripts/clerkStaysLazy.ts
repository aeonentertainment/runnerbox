import type { Plugin } from "vite";

// Fails the build when Clerk's code is in the entry chunk or any chunk it imports statically. The
// desktop app's page isn't a secure context and must never run it; only `platform/loadClerk.ts`,
// loaded with `import()`, may bring it in, and a static import elsewhere would ship it quietly.
export function clerkStaysLazy(): Plugin {
  return {
    name: "runnerbox:clerk-stays-lazy",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks = new Map(Object.values(bundle).flatMap((output) => (output.type === "chunk" ? [[output.fileName, output] as const] : [])));
      const loadedAtStart = new Set<string>();
      const visit = (fileName: string) => {
        if (loadedAtStart.has(fileName)) return;
        loadedAtStart.add(fileName);
        chunks.get(fileName)?.imports.forEach(visit);
      };
      chunks.forEach((chunk) => chunk.isEntry && visit(chunk.fileName));
      for (const fileName of loadedAtStart) {
        const clerk = Object.keys(chunks.get(fileName)?.modules ?? {}).find((id) => /[/\\]@clerk[/\\+]/.test(id));
        if (clerk) this.error(`${fileName} loads with the page and holds Clerk's ${clerk}; import Clerk only through platform/loadClerk.ts.`);
      }
    },
  };
}
