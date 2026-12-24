import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planCentring, type CentringInput, type CentringPlan } from "./bed-centring";

// The same file as Khayt's test/fixtures/bed-centring-vectors.json: change it there, then here.
const { cases } = JSON.parse(readFileSync(new URL("./bed-centring-vectors.json", import.meta.url), "utf8")) as { cases: { name: string; input: CentringInput; plan: CentringPlan | null }[] };
assert.equal(cases.length, 29);
for (const c of cases) test(`bed centring: ${c.name}`, () => assert.deepEqual(planCentring(c.input), c.plan));

// Our own step, for Khayt to take over: a plate that doesn't fit in the middle goes onto the bed as one block.
const own = JSON.parse(readFileSync(new URL("./bed-centring-block-vectors.json", import.meta.url), "utf8")) as { cases: { name: string; input: CentringInput; plan: CentringPlan | null }[] };
assert.equal(own.cases.length, 14);
for (const c of own.cases) test(`onto the bed as one block: ${c.name}`, () => assert.deepEqual(planCentring(c.input), c.plan));
