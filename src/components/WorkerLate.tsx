"use client";
// Under a progress line: the work hasn't begun after ten seconds (lib/start-worker.ts), and what to do about it.
import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import NoticeIcon from "@/components/NoticeIcon";
import { lateWorkers, startAgain, watchLateWorkers } from "@/lib/start-worker";

export default function WorkerLate({ busy }: { busy: boolean }) {
  const t = useTranslations("error");
  const late = useSyncExternalStore(watchLateWorkers, lateWorkers, () => 0) > 0 && busy;
  // The empty box stays on the page: a screen reader announces words put into a status, not a status that appears.
  return (
    <div role="status">
      {late && (
        <div className="notice notice-warn mt-4">
          <NoticeIcon level="warn" />
          <div className="min-w-0">
            <p>{t("slowStart")}</p>
            <button type="button" onClick={startAgain} className="btn-secondary btn-sm mt-3">{t("retry")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
