import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheKey, canonical, parseParams } from "../src/params.ts";

const parse = (qs: string) => parseParams(new URLSearchParams(qs));

test("defaults match tray.py", () => {
  const r = parse("");
  assert.ok(r.ok);
  assert.deepEqual(r.params, {
    width: 152.4, length: 225, desk: 25.4, tray_height: 124.2, overhang: 0,
    bed_x: 190, bed_y: 230, thread: true, step: false,
    back_rail: true, front_rail: true, front_rail_height: 60,
    back_rail_height: null, back_rail_length: null, front_rail_length: null,
  });
});

test("rail options: blank means automatic, bounds and flags are checked", () => {
  const ok = parse("back_rail_height=&front_rail_length=150&front_rail_height=45&back_rail=0");
  assert.ok(ok.ok);
  assert.equal(ok.params.back_rail_height, null);
  assert.equal(ok.params.front_rail_length, 150);
  assert.equal(ok.params.front_rail_height, 45);
  assert.equal(ok.params.back_rail, false);
  const bad = parse("back_rail_height=5&front_rail_length=9999&front_rail=maybe");
  assert.ok(!bad.ok);
  assert.equal(bad.errors.length, 3);
});

test("rails change the cache key", async () => {
  const a = parse(""); const b = parse("front_rail=0"); const c = parse("back_rail_height=100");
  assert.ok(a.ok && b.ok && c.ok);
  const keys = new Set([await cacheKey(a.params), await cacheKey(b.params), await cacheKey(c.params)]);
  assert.equal(keys.size, 3);
});

test("rejects out-of-range, non-numeric and bad booleans", () => {
  const r = parse("width=5000&length=abc&desk=-1&thread=maybe");
  assert.ok(!r.ok);
  assert.equal(r.errors.length, 4);
});

test("overhang 0 is allowed and unknown params are ignored", () => {
  const r = parse("overhang=0&evil=1");
  assert.ok(r.ok);
  assert.equal(r.params.overhang, 0);
});

test("same params give the same key regardless of query order or float noise", async () => {
  const a = parse("width=140&length=200");
  const b = parse("length=200&width=140.000001");
  assert.ok(a.ok && b.ok);
  assert.equal(canonical(a.params), canonical(b.params));
  assert.equal(await cacheKey(a.params), await cacheKey(b.params));
});

test("different params or step/thread give different keys", async () => {
  const base = parse("");
  const other = parse("width=140");
  const step = parse("step=1");
  assert.ok(base.ok && other.ok && step.ok);
  const keys = new Set([await cacheKey(base.params), await cacheKey(other.params), await cacheKey(step.params)]);
  assert.equal(keys.size, 3);
  assert.match(await cacheKey(base.params), /^[0-9a-f]{16}$/);
});
