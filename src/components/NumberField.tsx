"use client";

import { useId, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { commitNumber, liveNumber, readNumber, stepNumber, type NumberRange } from "@/lib/number-field";
import { shownNumber } from "@/lib/shown-number";

type Box = NumberRange & {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  /** Decimals always shown ("3.0"); a value with more keeps them. */
  decimals?: number;
};

/**
 * Every number box on the site, in mm: a text box that reads a comma and a point alike (lib/number-field.ts says why)
 * and shows the number as the page's language writes it. What it hands on is a plain number. A value outside the range
 * is limited on blur or Enter, and `note` says so. Render <NumberNote> outside the <label>, or it joins the box's name.
 */
export function useNumberBox({ value, onChange, min, max, step = 1, decimals = 0 }: Box) {
  const t = useTranslations("numberField");
  const shown = shownNumber(useLocale());
  const noteId = useId();
  const show = (v: number) => (Number(v.toFixed(decimals)) === v ? shown.n(v, decimals) : shown.n(v));
  const [text, setText] = useState(() => show(value));
  const [limited, setLimited] = useState<{ by: "min" | "max"; to: number } | null>(null);
  // Follow a value that changes from outside (a preset, another printer), but never rewrite what is being typed.
  const [last, setLast] = useState(value);
  if (last !== value) {
    setLast(value);
    if (readNumber(text) !== value) setText(show(value));
  }
  const put = (v: number, by: "min" | "max" | null) => {
    setText(show(v));
    if (by) setLimited({ by, to: v });
    if (v !== value) onChange(v);
  };
  const over = (n: number | null) => (n === null ? null : n > max ? "max" : n < min ? "min" : null);
  const commit = () => put(commitNumber(text, { min, max }, value), over(readNumber(text)));
  const note = limited?.to !== value ? "" : limited.by === "max" ? t("max", { max: shown.n(max) }) : t("min", { min: shown.n(min) });
  return {
    input: {
      type: "text",
      role: "spinbutton",
      inputMode: "decimal",
      autoComplete: "off",
      "aria-valuemin": min,
      "aria-valuemax": max,
      "aria-valuenow": value,
      "aria-valuetext": show(value),
      "aria-describedby": noteId,
      value: text,
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        setText(e.target.value);
        setLimited(null);
        const v = liveNumber(e.target.value, { min, max });
        if (v !== null && v !== value) onChange(v);
      },
      onBlur: commit,
      onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "Enter") commit();
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault(); // the caret stays where it is
        const from = commitNumber(text, { min, max }, value);
        const v = stepNumber(from, e.key === "ArrowUp" ? 1 : -1, step, { min, max });
        setLimited(null);
        put(v, v !== from ? null : v === max ? "max" : "min");
      },
    } as const,
    note: { id: noteId, text: note },
  };
}

/** Says that a value was limited. Always there, so that a screen reader hears it when it fills. */
export function NumberNote({ id, text }: { id: string; text: string }) {
  return <p id={id} role="status" className={text ? "mt-1 text-xs text-amber-200" : "sr-only"}>{text}</p>;
}

/** A number box under its label. */
export default function NumberField({ label, className, ...box }: Box & { label: string; className?: string }) {
  const { input, note } = useNumberBox(box);
  return (
    <div className="text-xs text-fg-muted">
      <label>
        {label}
        <input {...input} className={`${className ?? ""} max-md:min-h-11`} />
      </label>
      <NumberNote {...note} />
    </div>
  );
}
