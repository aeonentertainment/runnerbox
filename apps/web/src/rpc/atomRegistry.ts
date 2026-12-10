import { RegistryContext } from "@effect/atom-react";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { createElement, useSyncExternalStore } from "react";

export const appAtomRegistry = AtomRegistry.make();

// runnerbox: a reader subscribes once to its atom's node, and a reset removes every node, so a reader left
// mounted would never hear of a new value. Each reset therefore remounts everything under the
// provider, and every reader subscribes afresh. React state under it, such as a half-typed form,
// starts over too: readers across the app hold the registry and its subscriptions, so nothing
// narrower is sure to leave none of them stale.
let resets = 0;
const onReset = new Set<() => void>();
const subscribeToResets = (listener: () => void) => {
  onReset.add(listener);
  return () => onReset.delete(listener);
};

// Forgets every answer the atoms cached, for the app's readers as well as the registry.
export function resetAtoms() {
  appAtomRegistry.reset();
  resets += 1;
  onReset.forEach((listener) => listener());
}

export function AppAtomRegistryProvider({ children }: React.PropsWithChildren) {
  const key = useSyncExternalStore(subscribeToResets, () => resets);
  return createElement(RegistryContext.Provider, { key, value: appAtomRegistry }, children);
}

/**
 * Calls `listener` with each value after the current one. A bare `subscribe` never computes a
 * derived atom nobody has read, so it never learns its parents and never fires.
 */
export function subscribeAtomChanges<A>(
  atom: Atom.Atom<A>,
  listener: (value: A) => void,
): () => void {
  let current = true;
  return appAtomRegistry.subscribe(
    atom,
    (value) => {
      if (current) {
        current = false;
        return;
      }
      listener(value);
    },
    { immediate: true },
  );
}
