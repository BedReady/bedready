#!/usr/bin/env node
// A pull request that changes the extension zips must also raise the extension's version.
//
// The site serves public/bedready-*.zip, and the same files go to the Chrome Web Store and to Mozilla,
// where a reviewer may compare them. The zips inline the converter engine, so a fix in
// src/lib/convert.ts changes them without anybody thinking about the extension: until Dec 22 2026 that
// left two different downloads both called 0.6.18. Numbers cost nothing, and a store may skip some.
//
// extension-artifact.test.mts proves the zips match the source; only a comparison with the base branch
// can prove the number moved, so this runs where the history is (whats-new.yml).
// Locally: node scripts/check-extension-version.mjs [base]
import { execFileSync } from "node:child_process";
import { unzipSync, strFromU8 } from "fflate";

export const ZIPS = ["public/bedready-extension.zip", "public/bedready-firefox.zip"];

/** Is version a higher than b? Compared number by number: 0.6.10 is higher than 0.6.9. */
export function isHigher(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/**
 * @param {{ changed: string[], versions: string[], baseVersions: string[] }} pr
 *   changed: the zips this PR changes; versions: inside its zips; baseVersions: inside the base branch's.
 */
export function verdict({ changed, versions, baseVersions }) {
  if (new Set(versions).size !== 1) return { ok: false, why: `The two zips carry different versions (${versions.join(", ")}). Set the same one in extension/manifest.json and manifest.firefox.json.` };
  if (changed.length === 0) return { ok: true, why: "the zips are unchanged" };
  const version = versions[0];
  const taken = baseVersions.find((b) => !isHigher(version, b));
  if (taken) {
    return {
      ok: false,
      why:
        `This PR changes ${changed.join(" and ")} but the version is ${version}, and the base branch already serves ${taken}.\n` +
        `Raise "version" in extension/manifest.json and extension/manifest.firefox.json, then run: npm run build:ext`,
    };
  }
  return { ok: true, why: `the zips changed and the version is now ${version}` };
}

const git = (...args) => execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
const zipAt = (ref, path) => git("show", `${ref}:${path}`);
const versionIn = (zip) => JSON.parse(strFromU8(unzipSync(new Uint8Array(zip))["manifest.json"])).version;

function main() {
  const base = `origin/${process.argv[2] || process.env.GITHUB_BASE_REF || "main"}`;
  // What the PR changed is measured from where it branched; the number it needs, from the base's tip:
  // two open PRs would otherwise both take the same next one.
  const fork = git("merge-base", base, "HEAD").toString().trim();
  const v = verdict({
    changed: ZIPS.filter((z) => !zipAt("HEAD", z).equals(zipAt(fork, z))),
    versions: ZIPS.map((z) => versionIn(zipAt("HEAD", z))),
    baseVersions: ZIPS.map((z) => versionIn(zipAt(base, z))),
  });
  if (v.ok) return console.log(`Extension version: ok (${v.why})`);
  console.error(`::error title=Extension version::${v.why.replace(/\n/g, "%0A")}`);
  process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main();
