"use client";

import { useEffect, useState } from "react";
import { commitNumber, liveNumber } from "@/lib/number-field";

/**
 * A number input that keeps what was typed and clamps only when the value is committed (blur or
 * Enter). See lib/number-field.ts. An out-of-range entry is marked with :user-invalid (only after the
 * person has interacted) until the commit puts it back in range.
 */
export default function NumberField({
  value, onChange, min, max, step, className,
}: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; className?: string }) {
  const [raw, setRaw] = useState(String(value));
  // A value changed elsewhere (a preset, a reset) shows here, unless it is what is being typed.
  useEffect(() => {
    setRaw((r) => (liveNumber(r, { min, max }) === value ? r : String(value)));
  }, [value, min, max]);
  const commit = () => {
    const v = commitNumber(raw, { min, max }, value);
    setRaw(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <input
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      value={raw}
      onChange={(e) => {
        setRaw(e.target.value);
        const v = liveNumber(e.target.value, { min, max });
        if (v !== null && v !== value) onChange(v);
      }}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
      className={`${className ?? ""} max-md:min-h-11 user-invalid:border-red-400`}
    />
  );
}
