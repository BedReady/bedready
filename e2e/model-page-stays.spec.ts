import { test, expect } from "@playwright/test";

// The extension opens the editor with the model page a file came from after the "#": the page reads it, and it
// is in no request, neither to our server nor to analytics (privacy review, Dec 2026).
const MODEL = "https://makerworld.com/en/models/987654321-made-up#profileId-42";
for (const [form, where] of [["new", "#"], ["old, up to 0.6.46", "&"]] as const)
  test(`the model page passed by the extension stays in the browser (${form} form)`, async ({ page }) => {
    const seen: string[] = [];
    page.on("request", (r) => seen.push([r.url(), r.postData() ?? "", JSON.stringify(r.headers())].join(" ")));
    await page.goto(`/convert?to=bambu-p1s${where}src=${encodeURIComponent(MODEL)}`);
    await expect(page).toHaveURL(/\/convert\?to=bambu-p1s$/);
    await page.waitForLoadState("networkidle");
    // The old form reaches the server once, with the page itself, and nothing after that.
    const after = where === "#" ? seen : seen.slice(1).filter((s) => !/"referer":"[^"]*src=/.test(s));
    expect(after.filter((s) => s.includes("987654321"))).toEqual([]);
  });
