import test from "node:test";
import assert from "node:assert/strict";
import { formatAxisTick, matchesProcessFilter } from "./forecastUtils.ts";

test("process filter matches FPC and SMT product types in any case and tolerates a missing type", () => {
  assert.equal(matchesProcessFilter("E-FPC", "FPC"), true);
  assert.equal(matchesProcessFilter("e-fpc", "FPC"), true);
  assert.equal(matchesProcessFilter("M-SMT", "SMT"), true);
  assert.equal(matchesProcessFilter("M-SMT", "FPC"), false);
  assert.equal(matchesProcessFilter("E-FPC", "SMT"), false);
  assert.equal(matchesProcessFilter("", "FPC"), false);
  assert.equal(matchesProcessFilter(null as unknown as string, "SMT"), false);
  assert.equal(matchesProcessFilter("", "ALL"), true);
});

test("axis ticks shorten thousands and millions without a trailing .0 on whole values", () => {
  const cases: [number, string][] = [
    [0, "0"], [5, "5"], [2.5, "2.5"], [999, "999"], [1000, "1K"], [1500, "1.5K"], [25000, "25K"],
    [1_000_000, "1M"], [2_500_000, "2.5M"], [12_000_000, "12M"],
  ];
  for (const [value, label] of cases) assert.equal(formatAxisTick(value), label, String(value));
});
