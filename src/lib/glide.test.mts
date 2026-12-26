import { test } from "node:test";
import assert from "node:assert/strict";
import { glideStep } from "./glide";

/** What is left of a turn after one second, at so many pictures a second. */
const left = (rate: number) => { let rest = 1; for (let i = 0; i < rate; i++) rest *= 1 - glideStep(1000 / rate).share; return rest; };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("at 60 pictures a second it glides as before", () => near(glideStep(1000 / 60).share, 0.05));
test("it lasts as long at 5, 10, 30, 120 and 240 pictures a second", () => { for (const rate of [5, 10, 30, 120, 240]) near(left(rate), left(60)); });
test("after a long gap it takes no bigger step than at 5 pictures a second", () => {
  for (const ms of [201, 5_000, 3_600_000]) assert.deepEqual(glideStep(ms), glideStep(200));
  assert.ok(glideStep(3_600_000).share < 0.5);
});
test("no time, or a clock that went back, moves nothing", () => { for (const ms of [0, -5]) assert.deepEqual(glideStep(ms), { seconds: 0, share: 0 }); });
