import { test } from "node:test";
import assert from "node:assert/strict";
import { clampSize, isPaneId, isSessionName, isTabId, isUnitName } from "./ids.ts";

test("isPaneId: accepts verified herdr base32 pane ids", () => {
  assert.ok(isPaneId("w1:p1"));
  assert.ok(isPaneId("w1:pM")); // this agent's own pane (M0)
  assert.ok(isPaneId("w12:p34"));
  assert.ok(isPaneId("wA:pG"));
});

test("isPaneId: rejects dangerous shapes", () => {
  assert.ok(!isPaneId("-x"));
  assert.ok(!isPaneId("../x"));
  assert.ok(!isPaneId("w1:pa")); // lowercase not allowed (base32)
  assert.ok(!isPaneId("w1:p1;rm"));
  assert.ok(!isPaneId("w1:p1/x"));
  assert.ok(!isPaneId("w1:p1 .."));
  assert.ok(!isPaneId("p1"));
  assert.ok(!isPaneId(""));
  assert.ok(!isPaneId("w1:pA extra"));
});

test("isSessionName: accepts default and webui-test-1", () => {
  assert.ok(isSessionName("default"));
  assert.ok(isSessionName("webui-test-1"));
  assert.ok(isSessionName("myproject"));
});

test("isSessionName: rejects empty, leading dash, slash, dotdot", () => {
  assert.ok(!isSessionName(""));
  assert.ok(!isSessionName("-x"));
  assert.ok(!isSessionName("a/b"));
  assert.ok(!isSessionName("a..b"));
  assert.ok(!isSessionName("."));
  assert.ok(!isSessionName("a b"));
  assert.ok(!isSessionName("a;b"));
});

test("clampSize: clamps to 2..500", () => {
  assert.equal(clampSize(1), 2);
  assert.equal(clampSize(9999), 500);
  assert.equal(clampSize(NaN), 2);
  assert.equal(clampSize(80), 80);
  assert.equal(clampSize(2), 2);
  assert.equal(clampSize(500), 500);
  assert.equal(clampSize(Infinity), 500);
  assert.equal(clampSize(-5), 2);
});

test("isTabId accepts w1:t1 and wA:tB, rejects -x, ../x, w1:t1;rm, w1:p1", () => {
  assert.ok(isTabId("w1:t1"));
  assert.ok(isTabId("wA:tB"));
  assert.ok(isTabId("w12:t34"));
  assert.ok(!isTabId("-x"));
  assert.ok(!isTabId("../x"));
  assert.ok(!isTabId("w1:t1;rm"));
  assert.ok(!isTabId("w1:p1"));
  assert.ok(!isTabId(""));
  assert.ok(!isTabId("t1"));
});

test("isUnitName rejects globs, slashes and a missing suffix", () => {
  assert.ok(isUnitName("herdr-webui-x-0123abcd.service"));
  assert.ok(isUnitName("herdr-webui-webui-test-1-deadbeef.service"));
  assert.ok(isUnitName("herdr-webui-x.service-0123abcd.service")); // "x.service" is a legal session name
  for (const bad of [
    "herdr-webui-*.service", "herdr-webui-*-0123abcd.service", // systemctl stop expands globs
    "../herdr-webui-x-0123abcd.service", "herdr-webui-x/0123abcd.service",
    "herdr-webui-x.service", "herdr-webui-x-0123abcd", // missing suffix pieces
    "herdr-webui-x-0123ABC.service", // not lowercase hex
    "herdr-webui--0123abcd.service", // empty name part
    "herdr-webui-x-0123abcd.service extra", "",
  ]) {
    assert.ok(!isUnitName(bad), bad);
  }
});
