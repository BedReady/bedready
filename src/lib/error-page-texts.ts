// The last-resort error page (app/global-error.tsx) has no next-intl above it, and every page carries it: so it
// brings its own few sentences. They are messages/<locale>.json `error`; error-page-texts.test.mts keeps them alike.
import { LOCALES } from "@/i18n/locales";

export type ErrorPageTexts = Record<"title" | "body" | "staleBody" | "retry" | "reload" | "home", string>;

export const ERROR_PAGE_TEXTS: Record<(typeof LOCALES)[number], ErrorPageTexts> = {
  "en": {
    title: "Something went wrong",
    body: "An unexpected error occurred. You can try again, or head back home.",
    staleBody: "Part of this page didn't load. BedReady may have been updated since you opened it, or the connection dropped. Reload the page.",
    retry: "Try again",
    reload: "Reload page",
    home: "Go home",
  },
  "ar": {
    title: "حدث خطأ ما",
    body: "حدث خطأ غير متوقع. يمكنك المحاولة مرة أخرى أو العودة إلى الصفحة الرئيسية.",
    staleBody: "لم يُحمَّل جزء من هذه الصفحة. ربما حُدِّث BedReady منذ أن فتحتها، أو انقطع الاتصال. أعد تحميل الصفحة.",
    retry: "حاول مجددًا",
    reload: "إعادة تحميل الصفحة",
    home: "الصفحة الرئيسية",
  },
  "de": {
    title: "Etwas ist schiefgelaufen",
    body: "Ein unerwarteter Fehler ist aufgetreten. Du kannst es erneut versuchen oder zur Startseite zurückkehren.",
    staleBody: "Ein Teil dieser Seite wurde nicht geladen. Vielleicht wurde BedReady aktualisiert, seit du sie geöffnet hast, oder die Verbindung wurde unterbrochen. Lade die Seite neu.",
    retry: "Erneut versuchen",
    reload: "Seite neu laden",
    home: "Zur Startseite",
  },
  "es": {
    title: "Algo salió mal",
    body: "Ocurrió un error inesperado. Puedes intentarlo de nuevo o volver al inicio.",
    staleBody: "Una parte de esta página no se cargó. Puede que BedReady se haya actualizado desde que la abriste, o que se haya cortado la conexión. Recarga la página.",
    retry: "Intentar de nuevo",
    reload: "Recargar la página",
    home: "Ir al inicio",
  },
  "fr": {
    title: "Une erreur est survenue",
    body: "Une erreur inattendue s’est produite. Vous pouvez réessayer ou revenir à l’accueil.",
    staleBody: "Une partie de cette page ne s’est pas chargée. BedReady a peut-être été mis à jour depuis que vous l’avez ouverte, ou la connexion a été coupée. Rechargez la page.",
    retry: "Réessayer",
    reload: "Recharger la page",
    home: "Accueil",
  },
  "ja": {
    title: "問題が発生しました",
    body: "予期しないエラーが発生しました。もう一度お試しいただくか、ホームに戻ってください。",
    staleBody: "このページの一部を読み込めませんでした。ページを開いた後に BedReady が更新されたか、接続が切れた可能性があります。ページを再読み込みしてください。",
    retry: "再試行",
    reload: "ページを再読み込み",
    home: "ホームへ",
  },
  "pt-BR": {
    title: "Algo deu errado",
    body: "Ocorreu um erro inesperado. Você pode tentar de novo ou voltar ao início.",
    staleBody: "Uma parte desta página não carregou. O BedReady pode ter sido atualizado desde que você a abriu, ou a conexão caiu. Recarregue a página.",
    retry: "Tentar de novo",
    reload: "Recarregar a página",
    home: "Ir para o início",
  },
  "tr": {
    title: "Bir şeyler ters gitti",
    body: "Beklenmeyen bir hata oluştu. Tekrar deneyebilir veya ana sayfaya dönebilirsiniz.",
    staleBody: "Bu sayfanın bir bölümü yüklenmedi. Sayfayı açtığınızdan beri BedReady güncellenmiş veya bağlantı kesilmiş olabilir. Sayfayı yeniden yükleyin.",
    retry: "Tekrar dene",
    reload: "Sayfayı yeniden yükle",
    home: "Ana sayfaya git",
  },
  "zh": {
    title: "出了点问题",
    body: "发生了意外错误。你可以重试，或返回首页。",
    staleBody: "此页面的一部分未能加载。可能是你打开页面后 BedReady 已更新，或者连接中断了。请重新加载页面。",
    retry: "重试",
    reload: "重新加载页面",
    home: "返回首页",
  },
};

/** The language an address is in: its first part, or English. */
export const localeOfPath = (path: string) => LOCALES.find((l) => l === path.split("/")[1]) ?? "en";
