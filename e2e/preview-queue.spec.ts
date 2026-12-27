// The 3D preview starts a picture only when the ones before are finished, and loses nothing by it: turned, recolored,
// resized or another file, the next picture shows the newest state. (Hidden tab, lost graphics and a wait without an
// answer are in src/lib/picture-queue.test.mts.)
import { test, expect, type Page } from "@playwright/test";
import { paintedThreeMF } from "./lib/threemf";

type Spy = { held: boolean; draws: number };
const file = (name: string) => ({ name, mimeType: "model/3mf", buffer: paintedThreeMF(["#112233", "#445566", "#778899", "#AABBCC"]) });
const picture = (page: Page) => page.getByRole("img", { name: /3D preview/ });
/** Counts what is ordered from the graphics. While `held`, they say "not finished". */
const spy = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as Spy, P = WebGL2RenderingContext.prototype, { getSyncParameter, drawArrays, drawElements } = P;
  w.held = false; w.draws = 0;
  P.getSyncParameter = function (...a) { return w.held ? this.UNSIGNALED : getSyncParameter.apply(this, a); };
  P.drawArrays = function (...a) { w.draws++; return drawArrays.apply(this, a); };
  P.drawElements = function (...a) { w.draws++; return drawElements.apply(this, a); };
});
const hold = (page: Page, held: boolean) => page.evaluate((h) => { (window as unknown as Spy).held = h; }, held);
const draws = (page: Page) => page.evaluate(() => (window as unknown as Spy).draws);
/** How much of the picture is magenta, read right after a picture was drawn. */
const magenta = (page: Page) => page.evaluate(() => new Promise<number>((done) => {
  const from = document.querySelector<HTMLCanvasElement>("canvas[aria-label^='3D preview']")!, c = document.createElement("canvas");
  c.width = from.width; c.height = from.height;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const look = () => {
    g.drawImage(from, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    if (!d[3]) return void requestAnimationFrame(look); // no picture in this turn
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > d[i + 1] + 40 && d[i + 2] > d[i + 1] + 40) n++;
    done(n);
  };
  requestAnimationFrame(look);
}));
async function open(page: Page) {
  await spy(page);
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles(file("one.3mf"));
  await expect(picture(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
}
/** From here no picture gets finished: at most the one being drawn is ordered yet. */
async function stopped(page: Page) {
  await hold(page, true);
  await page.waitForTimeout(300);
  return draws(page);
}

test("nothing new is started before the picture is finished, then the newest colors and size are drawn", async ({ page }) => {
  await open(page);
  expect(await magenta(page)).toBe(0);
  const before = await stopped(page);
  for (const color of ["#00ff00", "#ff00ff"]) {
    const slots = page.locator('input[type="color"]');
    for (let i = 0; i < 4; i++) await slots.nth(i).fill(color);
  }
  await page.setViewportSize({ width: 700, height: 800 });
  const box = (await picture(page).boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 180, box.y + 110, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect(await draws(page)).toBe(before);
  await hold(page, false);
  await expect.poll(() => magenta(page)).toBeGreaterThan(500);
  await expect.poll(async () => Math.round((await picture(page).boundingBox())!.width - (await picture(page).evaluate((e) => e.parentElement!.clientWidth)))).toBe(0);
});

test("another file while a picture is unfinished: its own picture comes", async ({ page }) => {
  await open(page);
  await stopped(page);
  await page.locator('input[type="file"]').first().setInputFiles(file("two.3mf"));
  await expect(page.getByText("two.3mf").first()).toBeVisible();
  await hold(page, false);
  await expect(picture(page)).toBeVisible();
  await expect(picture(page)).toHaveCount(1);
  const had = await draws(page);
  await expect.poll(() => draws(page)).toBeGreaterThan(had);
});

test("a picture that never gets finished holds the next one back only for a while", async ({ page }) => {
  await open(page);
  const before = await stopped(page);
  await expect.poll(() => draws(page), { timeout: 18_000 }).toBeGreaterThan(before);
});

for (const [name, lighter] of [["the processor draws", true], ["who draws is unclear", false]] as const) {
  test(`${name}: ${lighter ? "no shadow and no smoothed edges" : "the picture as always"}`, async ({ page }) => {
    // The test browser draws with the processor, so only the name has to be hidden.
    if (!lighter) await page.addInitScript(() => {
      const P = WebGL2RenderingContext.prototype, ask = P.getParameter;
      P.getParameter = function (k) { return k === 0x9246 ? "something new" : ask.call(this, k); };
    });
    await open(page);
    expect(await picture(page).evaluate((e) => (e as HTMLCanvasElement).getContext("webgl2")!.getContextAttributes()!.antialias)).toBe(!lighter);
    // One model: drawn once for the picture, once more for its shadow, and the floor that shows it.
    const [a, b] = await page.evaluate(() => new Promise<[number, number]>((done) => {
      const w = window as unknown as Spy, start = w.draws;
      let turns = 0, pictures = 0, last = w.draws;
      const look = () => { if (w.draws !== last) { pictures++; last = w.draws; } if (++turns < 40) requestAnimationFrame(look); else done([w.draws - start, pictures]); };
      requestAnimationFrame(look);
    }));
    expect(b).toBeGreaterThan(0);
    if (lighter) expect(a / b).toBeLessThan(2.5); else expect(a / b).toBeGreaterThan(2.5);
  });
}
