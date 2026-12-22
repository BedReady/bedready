// The extension's in-page toast, in a real browser: what a file name can and cannot do to it.
import { test, expect } from "@playwright/test";
import { build } from "esbuild";

test("the toast draws its icon and shows a file name as text, never as markup", async ({ page }) => {
  const out = await build({ entryPoints: ["extension/src/toast.ts"], bundle: true, write: false, format: "iife", globalName: "Toast" });
  await page.setContent("<!doctype html><body></body>");
  await page.evaluate(out.outputFiles[0]!.text + ";window.Toast = Toast");
  const name = '<img src=x onerror="window.pwned=1"><b>benchy</b>.3mf';
  for (const [state, paths] of [["working", 4], ["done", 1], ["error", 3]] as const) {
    await page.evaluate(([s, n]) => {
      const host = document.createElement("div");
      host.attachShadow({ mode: "open" }).replaceChildren((window as any).Toast.toastCard(s, n, "rtl"));
      document.body.replaceChildren(host);
    }, [state, name] as const);
    await expect(page.locator(".bd-msg")).toHaveText(name);
    await expect(page.locator(".bd-msg > *")).toHaveCount(0);
    await expect(page.locator('div[dir="rtl"] svg path')).toHaveCount(paths);
    // An <svg> made in the wrong namespace has the right markup and draws nothing.
    const box = await page.locator('div[dir="rtl"] svg').boundingBox();
    expect(box).toMatchObject({ width: 12, height: 12 });
  }
  expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
});
