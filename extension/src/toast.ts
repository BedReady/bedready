// The toast's contents, built as DOM nodes rather than parsed from a string.
//
// It appears on MakerWorld, Printables and Thingiverse, and its text comes from a download's file name.
// Assigning innerHTML there is also what Mozilla's validator lists as a reason to reject a version
// (0.6.18, Dec 2026), whatever the string holds. extension-no-html-strings.test.mts keeps it out.
export type ToastState = "working" | "done" | "error";

const SVG = "http://www.w3.org/2000/svg";

// Site tokens (Nov 2026 "build plate"): the toast is the dark plate with its brass edge while it
// works, emerald/red for done and failed — legible on the dark plate whatever the host page is.
const COLOR: Record<ToastState, string> = { working: "#c9a86a", done: "#34d399", error: "#f87171" };

// Drawn, not emoji. `⏳` and `⚠️` render as a different typeface on every OS — and this toast
// appears on somebody else's page, which makes it the least controlled surface the product has.
const ICON: Record<ToastState, { width: string; join: boolean; paths: { d: string; opacity?: string }[] }> = {
  working: {
    width: "1.8", join: false,
    paths: [{ d: "M8 2.4v3.2" }, { d: "M8 10.4v3.2", opacity: ".35" }, { d: "M13.6 8h-3.2", opacity: ".6" }, { d: "M5.6 8H2.4", opacity: ".85" }],
  },
  done: { width: "1.9", join: true, paths: [{ d: "m3.2 8.4 3.1 3.1 6.5-6.9" }] },
  error: { width: "1.7", join: true, paths: [{ d: "M8 2.6 14.4 13.4H1.6L8 2.6Z" }, { d: "M8 6.6v3" }, { d: "M8 11.5h.01" }] },
};

function toastIcon(state: ToastState): SVGSVGElement {
  const { width, join, paths } = ICON[state];
  const svg = document.createElementNS(SVG, "svg");
  const attrs: Record<string, string> = {
    viewBox: "0 0 16 16", width: "12", height: "12", fill: "none", stroke: "currentColor",
    "stroke-width": width, "stroke-linecap": "round", ...(join ? { "stroke-linejoin": "round" } : {}),
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const { d, opacity } of paths) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", d);
    if (opacity) p.setAttribute("opacity", opacity);
    svg.append(p);
  }
  return svg;
}

export function toastCard(state: ToastState, text: string, dir: string): HTMLDivElement {
  const c = COLOR[state];
  const card = document.createElement("div");
  card.setAttribute("dir", dir);
  card.style.cssText = `position:fixed;top:16px;right:16px;z-index:2147483647;font:13px/1.45 ui-sans-serif,system-ui,-apple-system,sans-serif;background:#1d1b17;color:#f4f2ec;border:1px solid ${c};border-left:4px solid ${c};border-radius:10px;padding:10px 14px;max-width:320px;box-shadow:0 8px 28px rgba(0,0,0,.4)`;
  const title = document.createElement("b");
  title.style.cssText = `color:${c};display:inline-flex;align-items:center;gap:6px`;
  title.append(toastIcon(state), "BedReady");
  const msg = document.createElement("div");
  msg.className = "bd-msg";
  msg.style.cssText = "margin-top:3px;color:#d2cec5";
  msg.textContent = text;
  card.append(title, msg);
  return card;
}
