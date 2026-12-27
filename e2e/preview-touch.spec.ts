// A finger on the 3D preview: up and down scrolls the page, sideways turns the model, two fingers zoom.
// The mouse keeps turning it in every direction. Real touches (the browser decides what they mean), no made-up events.
import { test, expect, type Page, type Locator } from "@playwright/test";
import { paintedThreeMF } from "./lib/threemf";

test.beforeEach(() => test.slow()); // each waits until the model stands still, several times

type Finger = [number, number];
async function open(page: Page): Promise<Locator> {
  await page.goto("/convert");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "model.3mf", mimeType: "model/3mf", buffer: paintedThreeMF() });
  const model = page.getByRole("img", { name: /3D preview/ });
  await expect(model).toBeVisible();
  await page.waitForLoadState("networkidle");
  await model.evaluate((e) => e.scrollIntoView({ block: "center" }));
  return model;
}
const scrolled = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
/** The model once it stands still, five looks in a row: it turns by itself until somebody touches it, and glides on for a moment. */
async function still(page: Page) {
  // Only a turn in which a picture was drawn can be read. In the others the canvas reads as empty.
  const look = () => page.evaluate(() => new Promise<string>((done) => {
    const canvas = document.querySelector("canvas")!, empty = document.createElement("canvas");
    empty.width = canvas.width; empty.height = canvas.height;
    const none = empty.toDataURL(), read = () => { const now = canvas.toDataURL(); if (now === none) requestAnimationFrame(read); else done(now); };
    requestAnimationFrame(read);
  }));
  let was = await look(), same = 0;
  await expect.poll(async () => { await page.waitForTimeout(150); const now = await look(); same = now === was ? same + 1 : 0; was = now; return same; }, { timeout: 15_000 }).toBeGreaterThanOrEqual(5);
  return was;
}
async function move(page: Page, from: Finger[], to: Finger[]) {
  const cdp = await page.context().newCDPSession(page), box = (await page.locator("canvas").first().boundingBox())!;
  const at = (k: number) => from.map(([x, y], i) => ({ id: i, x: box.x + box.width / 2 + x + (to[i][0] - x) * k, y: box.y + box.height / 2 + y + (to[i][1] - y) * k }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let k = 1; k <= 12; k++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(k / 12) }); await page.waitForTimeout(16); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.describe("with a finger", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("up and down scrolls the page and leaves the model alone", async ({ page }) => {
    await open(page);
    await move(page, [[0, 0]], [[90, 0]]); // now it no longer turns by itself
    const before = await still(page), top = await scrolled(page);
    await move(page, [[0, 80]], [[0, -120]]);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(top + 100);
    expect(await still(page)).toBe(before);
    const low = await scrolled(page);
    await move(page, [[0, 0]], [[0, 120]]);
    await expect.poll(() => scrolled(page)).toBeLessThan(low - 50);
  });

  test("sideways turns the model and the page stays", async ({ page }) => {
    await open(page);
    await move(page, [[0, 0]], [[60, 0]]);
    const before = await still(page), top = await scrolled(page);
    await move(page, [[-60, 0]], [[80, 10]]);
    expect(await still(page)).not.toBe(before);
    expect(await scrolled(page)).toBe(top);
  });

  test("two fingers zoom the model, not the page", async ({ page }) => {
    await open(page);
    await move(page, [[0, 0]], [[60, 0]]);
    const before = await still(page), top = await scrolled(page);
    await move(page, [[0, -30], [0, 30]], [[0, -110], [0, 110]]); // up and down, where the page might take it for scrolling
    expect(await still(page)).not.toBe(before);
    expect(await scrolled(page)).toBe(top);
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);
  });
});

test("the mouse still turns it up and down, and the wheel zooms", async ({ page }) => {
  const box = (await (await open(page)).boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2;
  const drag = async (dx: number, dy: number) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 8 }); await page.mouse.up(); };
  await drag(40, 0);
  const one = await still(page), top = await scrolled(page);
  await drag(0, 60);
  const two = await still(page);
  expect(two).not.toBe(one);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 300);
  expect(await still(page)).not.toBe(two);
  expect(await scrolled(page)).toBe(top);
});

test("on a slow device the model comes to rest just as soon", async ({ page }) => {
  await page.addInitScript(() => { // ten pictures a second
    const next = window.requestAnimationFrame.bind(window);
    let waiting: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (f) => waiting.push(f);
    setInterval(() => next((t) => { const now = waiting; waiting = []; now.forEach((f) => f(t)); }), 100);
  });
  const box = (await (await open(page)).boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 8 });
  await page.mouse.up();
  await still(page); // within 15 seconds; counted in pictures it took more than 30
});
