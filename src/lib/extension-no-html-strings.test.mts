// The extension never builds page content from a string of HTML. Run: `npm test`.
//
// Mozilla's validator warned on five of them in 0.6.18 and says they "can lead to rejections". It reads
// the BUNDLES, so a library that brings one in counts too: this checks the zip that gets uploaded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";

const SINK = /\.(?:inner|outer)HTML\s*\+?=(?!=)|\.insertAdjacentHTML\s*\(|\bdocument\.write(?:ln)?\s*\(|\.createContextualFragment\s*\(|\.setHTMLUnsafe\s*\(/;

test("the pattern sees each way of parsing a string as HTML, and not a comparison or a safe call", () => {
  for (const s of ['a.innerHTML = "";', "a.innerHTML=x", "a.outerHTML += x", 'a.insertAdjacentHTML("x", y)', "document.write(x)"]) assert.match(s, SINK);
  for (const s of ["a.innerHTML === x", "a.replaceChildren()", "a.textContent = x"]) assert.doesNotMatch(s, SINK);
});

test("no HTML strings in the extension's source", () => {
  for (const f of readdirSync("extension/src")) {
    const hit = readFileSync(`extension/src/${f}`, "utf8").split("\n").findIndex((l) => SINK.test(l));
    assert.equal(hit, -1, `extension/src/${f}:${hit + 1} parses a string as HTML; build the nodes instead`);
  }
});

test("no HTML strings in the bundles we upload", () => {
  for (const zip of ["bedready-extension.zip", "bedready-firefox.zip"]) {
    const files = unzipSync(new Uint8Array(readFileSync(`public/${zip}`)));
    const bundles = Object.keys(files).filter((n) => n.endsWith(".js"));
    assert.equal(bundles.length, 3, `${zip}: expected three bundles, got ${bundles}`);
    for (const n of bundles) assert.doesNotMatch(strFromU8(files[n]!), SINK, `${zip} → ${n}`);
  }
});
