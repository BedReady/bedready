// A test run is no visitor: its reports and conversions must not reach MakerRun (src/lib/local-host.ts).
import { expect, test } from "@playwright/test";

test("reports and the conversion count are answered here", async ({ request }) => {
  expect((await request.post("/api/client-error", { data: "{}" })).status()).toBe(204);
  expect((await request.post("/api/convert-count")).status()).toBe(204);
  expect((await request.get("/api/convert-count")).status()).toBe(204);
});

test("a file or an address sent from here is refused, not stored on the live site", async ({ request }) => {
  for (const path of ["/api/convert?mode=preserve", "/api/report-conversion", "/api/waitlist"]) expect((await request.post(path)).status(), path).toBe(503);
});

test("the browser's own policy reports end here too", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const urls = new Map<string, string>(), answers: number[] = [];
  cdp.on("Network.requestWillBeSent", (e) => { urls.set(e.requestId, e.request.url); });
  cdp.on("Network.responseReceived", (e) => { if (urls.get(e.requestId)?.endsWith("/api/client-error")) answers.push(e.response.status); });
  await page.goto("/convert");
  await page.evaluate(() => { document.createElement("div").innerHTML = "<b>x</b>"; }); // reported, not blocked
  await expect.poll(() => answers.length).toBeGreaterThan(0);
  expect(new Set(answers)).toEqual(new Set([204]));
});
