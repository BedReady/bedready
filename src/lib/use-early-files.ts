import { useEffect, type RefObject } from "react";

/** A file chosen while the page's script was still loading: nobody was listening, so take it once somebody is. */
export function useEarlyFiles(input: RefObject<HTMLInputElement | null>, take: (files: File[]) => void) {
  useEffect(() => {
    const el = input.current, files = Array.from(el?.files ?? []);
    if (!el || !files.length) return;
    el.value = "";
    take(files);
    // Once, when the page takes over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
