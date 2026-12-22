"use client";

import { useId } from "react";
import { imageTarget, printerLabel, targetGroups } from "@/lib/image-targets";
import type { Machine } from "@/lib/targets";

const KEY = "bedready:imageTarget";

/** The printer an image tool builds for, remembered per browser (a convenience: it may be unavailable). */
export function storedImageTarget(): Machine {
  try {
    return imageTarget(localStorage.getItem(KEY));
  } catch {
    return imageTarget(null);
  }
}

/**
 * "Print on": the image tools' printer select, grouped by maker, the U1 first (Figma
 * jVaEwz4pUB5vTXwh5vxXev, "Image tools — Print on picker" 46:247 and "Lithophane — Print on picker" 46:444).
 */
export default function PrinterPicker({
  value, onChange, label, hint, note, className,
}: { value: Machine; onChange: (m: Machine) => void; label: string; hint?: React.ReactNode; note?: React.ReactNode; className?: string }) {
  const id = useId();
  // Saved when the person picks, never on mount: a child's effects run before its page's, so saving
  // the initial U1 on mount overwrote the stored choice before the page had read it.
  const pick = (m: Machine) => {
    try {
      localStorage.setItem(KEY, m.id);
    } catch {
      /* storage unavailable: the choice lasts for this visit */
    }
    onChange(m);
  };
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-medium text-fg">{label}</label>
      <select
        id={id}
        value={value.id}
        onChange={(e) => pick(imageTarget(e.target.value))}
        className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg"
      >
        {targetGroups().map((g) => (
          <optgroup key={g.vendor} label={g.vendor}>
            {g.machines.map((m) => (
              <option key={m.id} value={m.id} className="bg-surface">{printerLabel(m)}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {hint && <p className="mt-2 text-xs text-fg-subtle">{hint}</p>}
      {note && <p className="notice notice-info mt-2">{note}</p>}
    </div>
  );
}
