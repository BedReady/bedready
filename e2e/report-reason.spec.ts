// "Send us this file" sends the file, where it failed, a reason from the closed list and the site version: what the line
// beside the button says, and nothing from inside the file.
import { test, expect, type Page } from "@playwright/test";
import { paintedThreeMF } from "./lib/threemf";

const good = paintedThreeMF(["#112233", "#445566"]);
const FILE = { name: "model.3mf", mimeType: "model/3mf", buffer: good };
const LINE = "Only when you click — sends this one .3mf, the kind of error and the site version, so we can debug the failure.";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/client-error", (r) => r.fulfill({ status: 204 }));
  await page.route("**/version.txt", (r) => r.fulfill({ body: "aaaaaaa", contentType: "text/plain" }));
  await page.addInitScript(() => {
    const w = window as unknown as { sent: Record<string, string>[]; crash?: string };
    const real = window.fetch;
    w.sent = [];
    window.fetch = async (url, init) => {
      if (!String(url).includes("/api/report-conversion")) return real(url, init);
      w.sent.push(Object.fromEntries([...(init!.body as FormData)].map(([k, v]) => [k, typeof v === "string" ? v : `file ${v.name}`])));
      return new Response("{}", { status: 200 });
    };
    const post = Worker.prototype.postMessage as (...a: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...a: unknown[]) {
      if (w.crash && (a[0] as { kind?: string })?.kind === w.crash) return void this.dispatchEvent(new ErrorEvent("error", { message: "secret-name.stl" }));
      return post.apply(this, a);
    } as typeof Worker.prototype.postMessage;
  });
  await page.goto("/convert");
  await page.waitForFunction(() => {
    const el = document.querySelector('input[type="file"]');
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));
  });
  await page.evaluate(() => { document.documentElement.dataset.version = "aaaaaaa"; }); // a local build has none
});

const choose = (page: Page, buffer: Buffer) => page.locator('input[type="file"]').first().setInputFiles({ ...FILE, buffer });
const crash = (page: Page, kind?: string) => page.evaluate((k) => { (window as unknown as { crash?: string }).crash = k; }, kind);
const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: Record<string, string>[] }).sent);
const send = (page: Page) => page.getByRole("button", { name: /Send us this file/i });

test("a file that can't be read: where, why and the version, and the line says so", async ({ page }) => {
  await choose(page, good.subarray(0, Math.floor(good.length / 2)));
  await expect(page.getByText(LINE)).toBeVisible();
  expect(await sent(page)).toEqual([]); // nothing before the click
  await send(page).click();
  await expect(page.getByText(/file sent/i)).toBeVisible();
  expect(await sent(page)).toEqual([{ file: "file model.3mf", error: "Couldn't read that 3MF.", note: "read-error bad_zip aaaaaaa" }]);
});

test("the conversion fails: its own reason, not the one of the file before", async ({ page }) => {
  await choose(page, Buffer.from("hello"));
  await expect(send(page)).toBeVisible();
  await choose(page, good);
  await crash(page, "clean");
  await page.getByRole("button", { name: /Clean for U1/i }).click();
  await expect(page.getByText(LINE)).toBeVisible();
  await send(page).click();
  await expect(page.getByText(/file sent/i)).toBeVisible();
  const [report, ...more] = await sent(page);
  expect(more).toEqual([]);
  expect(report.note).toBe("convert-error worker_crashed aaaaaaa");
  expect(JSON.stringify(report)).not.toContain("secret-name");
});

test("a result that only looks wrong has no error: the note stays as it was", async ({ page }) => {
  await choose(page, good);
  await page.getByRole("button", { name: /Clean for U1/i }).click();
  await page.getByRole("button", { name: "Send us the file", exact: true }).click();
  await expect(page.getByText(/file sent/i)).toBeVisible();
  expect((await sent(page)).map((r) => r.note)).toEqual(["bad-result"]);
});
