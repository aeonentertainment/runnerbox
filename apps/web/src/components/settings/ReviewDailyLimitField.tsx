import { REVIEW_AUTO_PER_DAY } from "@runnerbox/contracts";
import { useRef, useState } from "react";
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from "../ui/number-field.tsx";

// How many reviews start on their own a day. The number being edited or saved is held here, so
// steps add up and the field isn't snapped back to `saved` while the server answers. Once the
// newest save settles, saved or refused, the field shows the server's number again, unless the
// owner has edited it since. A field left empty shows the number on its way, or else `saved`.
export function ReviewDailyLimitField({ saved, disabled, onSave }: { saved: number; disabled: boolean; onSave: (autoPerDay: number) => Promise<void> }) {
  // Null while the field shows `saved`; an empty field being edited holds `{ value: null }`.
  const [editing, setEditing] = useState<{ readonly value: number | null } | null>(null);
  // Saves count up, so only the newest one's answer hands the field back to `saved`.
  const sent = useRef(0);
  const settled = useRef(0);
  const newest = useRef(saved);
  const commit = (value: number | null) => {
    const pending = sent.current !== settled.current;
    if (value === null) {
      // Left empty while a save is on its way: show that number, which its answer then hands back.
      setEditing(pending ? { value: newest.current } : null);
      return;
    }
    if (value === saved && !pending) {
      setEditing(null);
      return;
    }
    const ticket = ++sent.current;
    newest.current = value;
    void onSave(value).finally(() => {
      if (sent.current !== ticket) return;
      settled.current = ticket;
      setEditing((current) => (current?.value === value ? null : current));
    });
  };
  return (
    <NumberField
      size="sm"
      className="w-28"
      min={REVIEW_AUTO_PER_DAY.minimum}
      max={REVIEW_AUTO_PER_DAY.maximum}
      // Whole numbers only: a typed 12.5 commits as 13.
      format={{ maximumFractionDigits: 0 }}
      value={editing === null ? saved : editing.value}
      disabled={disabled}
      onValueChange={(value) => setEditing({ value })}
      onValueCommitted={commit}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label="Fewer" />
        {/* Base UI commits a typed number on blur only, so Enter leaves the field to commit it. */}
        <NumberFieldInput aria-label="Automatic reviews per day" onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()} />
        <NumberFieldIncrement aria-label="More" />
      </NumberFieldGroup>
    </NumberField>
  );
}
