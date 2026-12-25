// Saves a file from a web page. Safari names it only that way, and in a private window the download is then the private
// window's own. The popup injects this function into the active tab, so it may use nothing outside itself; the content script calls it.
// Returns the file's address, by which the browser lists the download, or null.
// The link stays out of the page's document. Only Safari needs it there (`attach`).
export function pageDownload(b64: string, name: string, attach: boolean): string | null {
  try {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u8], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.style.display = "none";
    if (attach) document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 60_000); // the browser may ask the person first
    return url;
  } catch {
    return null;
  }
}
