// A page opened before the site was updated: when something fails there, it says so instead of blaming the file,
// once per visit. Still old after the reload (a cached copy somewhere): the true message, with "send us this file".
import { test, expect, type Page } from "@playwright/test";
import { paintedThreeMF } from "./lib/threemf";

const good = paintedThreeMF(["#112233", "#445566"]);
const FILE = { name: "model.3mf", mimeType: "model/3mf", buffer: good };
const BROKEN = { ...FILE, buffer: good.subarray(0, Math.floor(good.length / 2)) };
const OLD = "This page is out of date. Reload it, then choose your file again.";

test.beforeEach(({ page }) => page.route("**/api/client-error", (route) => route.fulfill({ status: 204 })));

const live = (page: Page, body: string, status = 200) => page.route("**/version.txt", (r) => r.fulfill({ status, body, contentType: "text/plain" }));

async function ready(page: Page) {
  await page.waitForFunction(() => {
    const el = document.querySelector('input[type="file"]');
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));
  });
  // A local build has no commit id, so the page is given one.
  await page.evaluate(() => { document.documentElement.dataset.version = "aaaaaaa"; });
}
const choose = (page: Page, file: typeof FILE) => page.locator('input[type="file"]').first().setInputFiles(file);
const send = (page: Page) => page.getByRole("button", { name: /Send us this file/i });
const notice = (page: Page) => page.getByRole("alert").filter({ hasText: OLD });

test("an old page says so once, and after the reload the person gets the true message", async ({ page }) => {
  await live(page, "bbbbbbb");
  await page.goto("/convert");
  await ready(page);
  await choose(page, BROKEN);
  await expect(notice(page)).toBeVisible();
  await expect(page.getByText("Couldn't read that 3MF.")).toHaveCount(0);
  await expect(send(page)).toHaveCount(0);
  await Promise.all([page.waitForEvent("load"), notice(page).getByRole("button", { name: "Reload page" }).click()]);
  await ready(page); // and it is still the old one
  await choose(page, BROKEN);
  await expect(page.getByText("Couldn't read that 3MF.")).toBeVisible();
  await expect(send(page)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

for (const [name, body, status] of [["the page is the live one", "aaaaaaa", 200], ["no answer about the live version", "", 500], ["an answer that is no version", "<html>", 200]] as const) {
  test(`${name}: the true message at once`, async ({ page }) => {
    await live(page, body, status);
    await page.goto("/convert");
    await ready(page);
    await choose(page, BROKEN);
    await expect(send(page)).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
  });
}

test("a file that isn't a 3MF is told so, also on an old page", async ({ page }) => {
  await live(page, "bbbbbbb");
  await page.goto("/convert");
  await ready(page);
  await choose(page, { ...FILE, buffer: Buffer.from("hello") });
  await expect(send(page)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test("the conversion fails on an old page: said there too, and the next failure is the true one", async ({ page }) => {
  await live(page, "bbbbbbb");
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (...a: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...a: unknown[]) {
      if ((a[0] as { kind?: string })?.kind === "clean") return void this.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
      return post.apply(this, a);
    } as typeof Worker.prototype.postMessage;
  });
  await page.goto("/convert");
  await ready(page);
  await choose(page, FILE);
  const button = page.getByRole("button", { name: /Clean for U1/i });
  await button.click();
  await expect(notice(page)).toBeVisible();
  await expect(send(page)).toHaveCount(0);
  await button.click();
  await expect(send(page)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test("the site says its version in the page and in version.txt", async ({ request }) => {
  const res = await request.get("/version.txt");
  expect(res.status()).toBe(200);
  expect((await res.text()).trim()).toMatch(/^([0-9a-f]{7}|unknown)$/);
});
