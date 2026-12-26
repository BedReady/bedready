// The line in the 3D preview's box while the picture is prepared: it comes only when that takes a moment, and it
// never stays. On both pages that have a preview.
import { test, expect, type Page } from "@playwright/test";
import { gradientPng, paintedThreeMF } from "./lib/threemf";

const LINE = "Preparing the preview…";
const model = (name: string) => ({ name, mimeType: "model/3mf", buffer: paintedThreeMF(["#112233", "#445566", "#778899", "#AABBCC"]) });
const PAGES = {
  "/convert": (page: Page, name = "one.3mf") => page.locator('input[type="file"]').first().setInputFiles(model(name)),
  "/image": (page: Page, name = "one.png") => page.locator('input[type="file"]').first().setInputFiles({ name, mimeType: "image/png", buffer: gradientPng() }),
};

/** Graphics that say "not finished" for as long as `held` is set. */
const slowGraphics = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { held: boolean }, P = WebGL2RenderingContext.prototype, ask = P.getSyncParameter;
  w.held = true;
  P.getSyncParameter = function (...a) { return w.held ? this.UNSIGNALED : ask.apply(this, a); };
});
const release = (page: Page) => page.evaluate(() => { (window as unknown as { held: boolean }).held = false; });
const picture = (page: Page) => page.getByRole("img", { name: /3D preview/ });

for (const [path, choose] of Object.entries(PAGES)) {
  test(`${path}: said while it takes long, gone with the picture`, async ({ page }) => {
    await slowGraphics(page);
    await page.goto(path);
    await choose(page);
    await expect(page.getByRole("status").filter({ hasText: LINE })).toBeVisible();
    await expect(picture(page)).toBeHidden();
    await release(page);
    await expect(picture(page)).toBeVisible();
    await expect(page.getByText(LINE)).toHaveCount(0);
  });

  test(`${path}: no 3D in this browser, only the message about it`, async ({ page }) => {
    await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, { apply: (f, self, a) => (/webgl/.test(a[0]) ? null : Reflect.apply(f, self, a)) }); });
    await page.goto(path);
    await choose(page);
    await expect(page.getByText(/can't show the 3D preview/)).toBeVisible();
    await page.waitForTimeout(700); // past the half second
    await expect(page.getByText(LINE)).toHaveCount(0);
  });

  test(`${path}: drawing fails, the line still goes`, async ({ page }) => {
    await page.addInitScript(() => { WebGL2RenderingContext.prototype.fenceSync = () => { throw new Error("made up"); }; });
    await page.goto(path);
    await choose(page);
    await expect(picture(page)).toBeVisible();
    const one = await picture(page).screenshot();
    await expect.poll(async () => (await picture(page).screenshot()).equals(one)).toBe(false); // drawn, and it turns
    await page.waitForTimeout(700);
    await expect(page.getByText(LINE)).toHaveCount(0);
  });
}

test("the graphics are lost while waiting: the line goes", async ({ page }) => {
  await slowGraphics(page);
  await page.goto("/convert");
  await PAGES["/convert"](page);
  await expect(page.getByText(LINE)).toBeVisible();
  await page.evaluate(() => document.querySelector("canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext());
  await expect(page.getByText(LINE)).toHaveCount(0);
});

test("graphics that never finish: the line goes after a quarter of a minute", async ({ page }) => {
  await slowGraphics(page);
  await page.goto("/convert");
  await PAGES["/convert"](page);
  await expect(page.getByText(LINE)).toBeVisible();
  await expect(page.getByText(LINE)).toHaveCount(0, { timeout: 18_000 });
  await expect(picture(page)).toBeVisible();
});

test("another file picked while waiting leaves no old line behind", async ({ page }) => {
  await slowGraphics(page);
  await page.goto("/convert");
  await PAGES["/convert"](page);
  await expect(page.getByText(LINE)).toBeVisible();
  await PAGES["/convert"](page, "two.3mf");
  await expect(page.getByText("two.3mf").first()).toBeVisible();
  await expect(page.getByText(LINE)).toHaveCount(1);
  await release(page);
  await expect(picture(page)).toBeVisible();
  await expect(picture(page)).toHaveCount(1);
  await expect(page.getByText(LINE)).toHaveCount(0);
});

test("in the page's language", async ({ page }) => {
  await slowGraphics(page);
  await page.goto("/ar/image");
  await PAGES["/image"](page);
  await expect(page.getByText("جارٍ تحضير المعاينة…")).toBeVisible();
});
