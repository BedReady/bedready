"use client";
import { useTranslations } from "next-intl";
import NoticeIcon from "./NoticeIcon";

/** The open page is older than the live site: said instead of blaming the file (lib/old-page.ts). */
export default function PageIsOld() {
  const t = useTranslations("error");
  return (
    <div role="alert" className="notice notice-warn mt-4">
      <NoticeIcon level="warn" />
      <div className="min-w-0">
        <p>{t("old")}</p>
        <button onClick={() => location.reload()} className="btn-secondary btn-sm mt-3">{t("reload")}</button>
      </div>
    </div>
  );
}
