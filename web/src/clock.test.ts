import { test } from "node:test";
import assert from "node:assert/strict";
import { nowMs, setServerNow } from "./clock.ts";

const skew = () => nowMs() - Date.now();
const near = (got: number, want: number) => assert.ok(Math.abs(got - want) < 50, `${got} is not ~${want}`);

test("setServerNow stores server minus device; nowMs applies it; a later frame replaces it", () => {
  setServerNow(Date.now(), Date.now());
  near(skew(), 0);
  setServerNow(1_000_000, 400_000);
  near(skew(), 600_000);
  setServerNow(400_000, 1_000_000);
  near(skew(), -600_000);
  setServerNow(5_000, 5_000);
  near(skew(), 0);
});

test("garbage leaves the offset unchanged: NaN, Infinity, a string, undefined, an offset beyond 24 h", () => {
  setServerNow(1_000_000, 400_000);
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "1000000", undefined, null, {}]) setServerNow(bad, 400_000);
  setServerNow(400_000 + 25 * 3_600_000, 400_000);
  setServerNow(400_000 - 25 * 3_600_000, 400_000);
  near(skew(), 600_000);
  setServerNow(400_000 + 23 * 3_600_000, 400_000); // inside the limit: taken
  near(skew(), 23 * 3_600_000);
  setServerNow(5_000, 5_000);
});
