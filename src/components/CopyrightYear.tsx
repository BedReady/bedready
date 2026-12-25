"use client";
import { useSyncExternalStore } from "react";

const never = () => () => {};

/** The year now. The pages are built ahead of time, so the server's year is the build's (`built`) until the browser says its own. */
export default function CopyrightYear({ built }: { built: number }) {
  return <>{useSyncExternalStore(never, () => new Date().getFullYear(), () => built)}</>;
}
