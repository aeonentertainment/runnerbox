import { type FocusEvent, useEffect, useState } from "react";

// A list that changes on its own, such as machines found on the network, held still while the
// pointer is over it or focus is in it, so a row never moves out from under a click or a key, and
// brought up to date once the person moves away.
export function useSteadyList<T>(latest: ReadonlyArray<T>) {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const [shown, setShown] = useState(latest);
  const engaged = pointer || focus;
  useEffect(() => {
    if (!engaged) setShown(latest);
  }, [engaged, latest]);
  return {
    shown: engaged ? shown : latest,
    hold: {
      onPointerEnter: () => setPointer(true),
      onPointerLeave: () => setPointer(false),
      onFocus: () => setFocus(true),
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setFocus(false);
      },
    },
  };
}
