// No filament profile on /orca-filaments may name a fan the Snapmaker U1 doesn't have. Eryone's
// presets switched a `filter_fan` in their start/end G-code, and a U1 without it stopped the print
// with an error (user report, 2026-12-17). See scripts/u1-fans.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { foreignFans, stripForeignFans, stripForeignFanLines } from "./u1-fans.mjs";

const PROFILES = path.join(process.cwd(), "public/orca-filaments/profiles");

test("no generated profile's G-code names a fan outside the U1's set", () => {
  const files = fs.readdirSync(PROFILES).filter((f) => f.endsWith(".json"));
  assert.ok(files.length > 1000, `expected the whole catalogue, got ${files.length} files`);
  const bad: string[] = [];
  for (const f of files) {
    const preset = JSON.parse(fs.readFileSync(path.join(PROFILES, f), "utf8"));
    for (const [k, v] of Object.entries(preset)) {
      if (!k.endsWith("_gcode")) continue;
      for (const s of [v].flat()) for (const fan of foreignFans(String(s))) bad.push(`${f} ${k}: ${fan}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("drops a named-fan line and keeps everything else", () => {
  assert.equal(stripForeignFanLines("; filament start gcode\nSET_FAN_SPEED FAN=filter_fan SPEED=1"), "; filament start gcode");
  assert.equal(stripForeignFanLines("M106 S255\n  set_fan_speed fan=exhaust_fan speed=0.5 ; x\nM107"), "M106 S255\nM107");
  assert.equal(stripForeignFanLines("M106 P2 S0\nSET_FAN_SPEED SPEED=0"), "M106 P2 S0\nSET_FAN_SPEED SPEED=0");
  const preset = { filament_start_gcode: ["; s\nSET_FAN_SPEED FAN=filter_fan SPEED=1"], filament_end_gcode: "M107", name: "FAN=x" };
  assert.equal(stripForeignFans(preset), true);
  assert.deepEqual(preset, { filament_start_gcode: ["; s"], filament_end_gcode: "M107", name: "FAN=x" });
  assert.equal(stripForeignFans(preset), false);
});
