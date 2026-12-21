// "Share on MakerRun" after a file is made (Dev Hub for Turki, 2026-12-21).
//
// What has to hold: the row appears only after a file exists, its link is MakerRun's upload with the
// agreed UTM tags in the page's language, clicking it opens a tab that RECEIVES THE FILE (the
// opener handoff), and × hides it for good. makerrun.com is faked here with a page that speaks the
// receiver half of convert-handoff.ts, so no request leaves the machine.
import { test, expect, type Page } from "@playwright/test";
import { paintedThreeMF, gradientPng } from "./lib/threemf";

const RECEIVER = `<!doctype html><title>waiting</title><script>
  addEventListener("message", (e) => {
    const d = e.data || {};
    if (d.type !== "bedready:handoff-file/1" || !(d.file instanceof Blob)) return;
    document.title = "got " + d.file.name + " " + d.file.size;
  });
  window.opener && window.opener.postMessage({ type: "bedready:handoff-ready/1" }, "*");
</script>`;

async function fakeMakerRun(page: Page) {
  await page.context().route("https://makerrun.com/**", (r) =>
    r.fulfill({ status: 200, contentType: "text/html", body: RECEIVER }),
  );
}

async function convert(page: Page, path = "/convert", button = /Clean for U1/i) {
  await page.goto(path);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: "painted-fixture.3mf",
    mimeType: "model/3mf",
    buffer: paintedThreeMF(),
  });
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button }).click()]);
}

test("after a conversion: tagged link, the file reaches the upload tab, × hides it for good", async ({ page }) => {
  await fakeMakerRun(page);
  await page.goto("/convert");
  await expect(page.getByTestId("share-makerrun")).toHaveCount(0); // nothing before a file exists

  await convert(page);
  const row = page.getByTestId("share-makerrun");
  await expect(row).toBeVisible();
  const link = row.getByRole("link", { name: /Share on MakerRun/ });
  const href = new URL((await link.getAttribute("href"))!);
  expect(href.origin + href.pathname).toBe("https://makerrun.com/upload");
  expect(Object.fromEntries(href.searchParams)).toEqual({
    utm_source: "bedready",
    utm_medium: "app",
    utm_campaign: "after-convert",
  });
  await expect(link).toHaveAttribute("target", "_blank");

  // The tab asks, the converter answers with the converted file.
  const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
  await expect.poll(() => tab.title(), { timeout: 15_000 }).toMatch(/^got .+\.3mf [1-9]\d*$/);
  await tab.close();

  // × hides it and does not drop keyboard focus on the floor.
  await row.getByRole("button", { name: "Don't show this again" }).click();
  await expect(row).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");

  // And it stays hidden on the next conversion.
  await convert(page);
  await expect(page.getByText(/Your file/i).first()).toBeVisible();
  await expect(page.getByTestId("share-makerrun")).toHaveCount(0);
});

test("Arabic: the link keeps the language", async ({ page }) => {
  await convert(page, "/ar/convert", /تجهيز لِU1/);
  const href = await page.getByTestId("share-makerrun").getByRole("link").getAttribute("href");
  expect(href).toMatch(/^https:\/\/makerrun\.com\/ar\/upload\?utm_source=bedready&utm_medium=app&utm_campaign=after-convert$/);
});

test("the image tool shows it after a download and hands over the .3mf", async ({ page }) => {
  await fakeMakerRun(page);
  await page.goto("/image");
  await page.locator('input[type="file"]').setInputFiles({ name: "gradient.png", mimeType: "image/png", buffer: gradientPng() });
  await expect(page.getByTestId("flat-palette")).toBeVisible();
  await expect(page.getByTestId("share-makerrun")).toHaveCount(0);
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Download U1 file/i }).click()]);
  const link = page.getByTestId("share-makerrun").getByRole("link", { name: /Share on MakerRun/ });
  const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
  await expect.poll(() => tab.title(), { timeout: 15_000 }).toMatch(/^got gradient\..+\.3mf [1-9]\d*$/);
});
