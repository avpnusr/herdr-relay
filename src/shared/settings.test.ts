import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALERT_DELAY_IDS,
  PALETTE_IDS,
  PALETTES,
  LEGACY_PALETTES,
  DEFAULT_SETTINGS,
  SESSION_ORDER_MAX,
  alertDelayMs,
  validateSetting,
  parseSettingsFile,
  validSessionOrder,
  validPut,
  putEqual,
  auditPut,
  DEFAULT_DECISION_ALERTS,
} from "./settings.ts";
import { DEFAULT_BACKGROUNDS, validBackgrounds } from "./background.ts";
import { DEFAULT_SESSION_ICONS, SESSION_ICONS_MAX } from "./sessionicons.ts";
import { STARTER_QUICK_REPLIES } from "./quickreplies.ts";

test("PALETTE_IDS, ALERT_DELAY_IDS and DEFAULT_SETTINGS", () => {
  assert.deepEqual(PALETTE_IDS, ["auto", "light", "dark", "contrast"]);
  assert.deepEqual(LEGACY_PALETTES, { teal: "dark", graphite: "dark" });
  assert.deepEqual(ALERT_DELAY_IDS, ["0", "1", "2", "5", "10", "15"]);
  assert.equal(SESSION_ORDER_MAX, 200);
  assert.deepEqual(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, palette: "auto" });
});

test("alertDelayMs: 0 means no delay, everything else is minutes", () => {
  assert.equal(alertDelayMs({ alertDelay: "0" }), 0);
  assert.equal(alertDelayMs({ alertDelay: "1" }), 60_000);
  assert.equal(alertDelayMs({ alertDelay: "2" }), 120_000);
  assert.equal(alertDelayMs({ alertDelay: "5" }), 300_000);
  assert.equal(alertDelayMs({ alertDelay: "10" }), 600_000);
  assert.equal(alertDelayMs({ alertDelay: "15" }), 900_000);
});

test("PALETTES: labels, notes and 7-char hex status bars (placeholders until the real tokens)", () => {
  assert.equal(PALETTES.auto.label, "Auto (follow the device)");
  assert.equal(PALETTES.light.label, "Light");
  assert.equal(PALETTES.dark.label, "Dark");
  assert.equal(PALETTES.contrast.label, "High contrast");
  for (const id of PALETTE_IDS) {
    assert.ok(PALETTES[id].note.length > 0, `${id} has a note`);
    assert.match(PALETTES[id].statusBar, /^#[0-9a-f]{6}$/i, `${id} statusBar is 7-char hex`);
  }
  assert.equal(PALETTES.light.statusBar, "#fffcfa");
  assert.equal(PALETTES.dark.statusBar, "#101114");
  assert.equal(PALETTES.contrast.statusBar, "#000000");
  assert.equal(PALETTES.auto.statusBar, "#fffcfa", "auto uses the LIGHT status bar");
  assert.equal(PALETTES.auto.statusBarDark, "#101114");
  assert.equal(Object.hasOwn(PALETTES.light, "statusBarDark"), false);
});

test("validateSetting accepts the palette ids and maps the legacy wire ids to dark", () => {
  for (const id of PALETTE_IDS) assert.deepEqual(validateSetting("palette", id), { key: "palette", value: id });
  assert.deepEqual(validateSetting("palette", "teal"), { key: "palette", value: "dark" });
  assert.deepEqual(validateSetting("palette", "graphite"), { key: "palette", value: "dark" });
  for (const v of ALERT_DELAY_IDS) assert.deepEqual(validateSetting("alertDelay", v), { key: "alertDelay", value: v });
});

test("validateSetting rejects unknown keys, bad values, non-strings and over-long values", () => {
  assert.equal(validateSetting("palette", "pink"), undefined);
  assert.equal(validateSetting("theme", "dark"), undefined);
  assert.equal(validateSetting("palette", 5), undefined);
  assert.equal(validateSetting("palette", ["dark"]), undefined);
  assert.equal(validateSetting(5, "dark"), undefined);
  assert.equal(validateSetting("palette", "x".repeat(33)), undefined);
  assert.equal(validateSetting("palette", "x".repeat(32)), undefined);
  assert.equal(validateSetting("palette", null), undefined);
  assert.equal(validateSetting("palette", undefined), undefined);
  for (const v of ["3", "60", "", "02", " 2", "2 ", 0, 2, null, ["2"], "x".repeat(33)]) assert.equal(validateSetting("alertDelay", v), undefined, `alertDelay ${JSON.stringify(v)}`);
});

test("parseSettingsFile: valid file, unknown keys dropped, no warning", () => {
  const r = parseSettingsFile('{"palette":"contrast","x":1}');
  assert.deepEqual(r, { settings: { ...DEFAULT_SETTINGS, palette: "contrast" } }); // an old file with only a palette gets the defaults silently
  assert.equal(r.warning, undefined);
  assert.deepEqual(parseSettingsFile('{"palette":"light"}'), { settings: { ...DEFAULT_SETTINGS, palette: "light" } });
  assert.deepEqual(parseSettingsFile('{"palette":"contrast","alertDelay":"5"}'), { settings: { ...DEFAULT_SETTINGS, palette: "contrast", alertDelay: "5" } });
  assert.deepEqual(parseSettingsFile('{"alertDelay":"10"}'), { settings: { ...DEFAULT_SETTINGS, alertDelay: "10" } }); // palette default, no warning
});

test("parseSettingsFile: each key is read independently; an unknown value drops only its own key", () => {
  const r = parseSettingsFile('{"palette":"nope","alertDelay":"15"}');
  assert.deepEqual(r.settings, { ...DEFAULT_SETTINGS, alertDelay: "15" }); // the valid delay survives
  assert.ok(r.warning, "warning present");
  assert.ok(!r.warning.includes("nope"), "warning must not contain file content");
  const r2 = parseSettingsFile('{"palette":"light","alertDelay":"3"}');
  assert.deepEqual(r2.settings, { ...DEFAULT_SETTINGS, palette: "light" }); // the valid palette survives
  assert.ok(r2.warning, "warning present");
  assert.equal(r2.warning, r.warning, "the same fixed reason string");
  const r3 = parseSettingsFile('{"palette":"nope","alertDelay":"3"}');
  assert.deepEqual(r3.settings, DEFAULT_SETTINGS);
  assert.ok(r3.warning, "warning present");
});

test("parseSettingsFile: unknown value falls back to defaults with a warning that does not echo the input", () => {
  const r = parseSettingsFile('{"palette":"nope"}');
  assert.deepEqual(r.settings, DEFAULT_SETTINGS);
  assert.ok(r.warning, "warning present");
  assert.ok(!r.warning.includes("nope"), "warning must not contain file content");
  assert.equal(r.warning, parseSettingsFile('{"palette":"other"}').warning, "fixed reason string");
});

test("parseSettingsFile: corrupt or empty content gives defaults and a warning without the content", () => {
  for (const text of ["not json", "", "{", '{"palette":', "[]", "null", '"dark"', '{"palette":5}', '{"palette":1e309}']) {
    const r = parseSettingsFile(text);
    assert.deepEqual(r.settings, DEFAULT_SETTINGS, `defaults for ${JSON.stringify(text)}`);
    assert.ok(r.warning, `warning for ${JSON.stringify(text)}`);
    if (text !== "" && text !== "{" && text !== "[]") {
      assert.ok(!r.warning.includes(text), `warning must not echo ${JSON.stringify(text)}`);
    }
    assert.ok(!r.warning.includes("not json"), "warning must not echo the content");
  }
});

test("parseSettingsFile: an object with no known key gives defaults without a warning", () => {
  for (const text of ["{}", '{"x":1}', '{"palette-x":"dark"}']) {
    const r = parseSettingsFile(text);
    assert.deepEqual(r.settings, DEFAULT_SETTINGS, `defaults for ${text}`);
    assert.equal(r.warning, undefined, `no warning for ${text}`);
  }
});

test("parseSettingsFile: __proto__ and constructor keys never pollute and never change the result", () => {
  const r = parseSettingsFile('{"__proto__":{"palette":"contrast"},"constructor":{"a":1},"palette":"light","x":9}');
  assert.deepEqual(r.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "the own palette key wins");
  assert.equal(({} as Record<string, unknown>).palette, undefined, "no prototype pollution");
  const r2 = parseSettingsFile('{"__proto__":{"palette":"contrast"}}');
  assert.deepEqual(r2.settings, DEFAULT_SETTINGS, "__proto__ is not a known key");
  assert.equal(({} as Record<string, unknown>).palette, undefined, "still no prototype pollution");
});

test("parseSettingsFile: returned settings are fresh copies, DEFAULT_SETTINGS and PALETTES are frozen", () => {
  const r = parseSettingsFile('{"palette":"nope"}');
  try { (r.settings as unknown as Record<string, unknown>).palette = "evil"; } catch { /* frozen or not: the default must survive */ }
  assert.equal(DEFAULT_SETTINGS.palette, "auto");
  try { (DEFAULT_SETTINGS as unknown as Record<string, unknown>).palette = "evil"; } catch { /* frozen: throws */ }
  assert.equal(DEFAULT_SETTINGS.palette, "auto");
  try { (PALETTES.dark as unknown as Record<string, unknown>).label = "evil"; } catch { /* frozen: throws */ }
  assert.equal(PALETTES.dark.label, "Dark");
  const r2 = parseSettingsFile('{"palette":"contrast","x":1}');
  try { (r2.settings as unknown as Record<string, unknown>).palette = "evil"; } catch { /* n/a */ }
  assert.equal(parseSettingsFile('{"palette":"contrast"}').settings.palette, "contrast");
  assert.equal(parseSettingsFile('{"palette":"contrast"}').settings.alertDelay, "2");
  assert.equal(DEFAULT_SETTINGS.palette, "auto");
});

test("parseSettingsFile: a hostile value never appears in the result", () => {
  const hostile = '<script>alert(1)</script>';
  const r = parseSettingsFile(JSON.stringify({ palette: hostile }));
  assert.deepEqual(r.settings, DEFAULT_SETTINGS);
  assert.ok(r.warning && !JSON.stringify(r).includes(hostile));
});

// --- sessionOrder (session order spec) -----------------------------------------------------------

test("validSessionOrder: shape and length first, every element a session name, frozen result", () => {
  assert.deepEqual(validSessionOrder([]), []);
  assert.deepEqual(validSessionOrder(["a", "b"]), ["a", "b"]);
  const twoHundred = Array.from({ length: 200 }, (_, i) => `s${i}`);
  assert.deepEqual(validSessionOrder(twoHundred), twoHundred, "exactly 200 ok");
  assert.equal(validSessionOrder(Array.from({ length: 201 }, (_, i) => `s${i}`)), undefined, "201 names");
  assert.equal(validSessionOrder("a"), undefined);
  assert.equal(validSessionOrder(null), undefined);
  assert.equal(validSessionOrder({ length: 1 }), undefined, "a fake array");
  for (const el of [["../x"], [""], [5], ["a b"], ["a".repeat(65)], ["a..b"], [undefined]] as unknown[][]) {
    assert.equal(validSessionOrder(el), undefined, JSON.stringify(el));
  }
  assert.equal(validSessionOrder(["a", "a"]), undefined, "duplicates refused (strict, the wire)");
  assert.deepEqual(validSessionOrder(["a", "a", "b"], true), ["a", "b"], "dedupe keeps the first (the file parser)");
  const r = validSessionOrder(["a", "b"])!;
  assert.throws(() => (r as unknown as string[]).push("c"), "the result is a frozen copy");
  assert.throws(() => (DEFAULT_SETTINGS.sessionOrder as unknown as string[]).push("x"), "the default order is frozen");
});

test("parseSettingsFile reads sessionOrder independently; an invalid order resets only that key", () => {
  assert.deepEqual(parseSettingsFile('{"sessionOrder":["b","a"]}'), { settings: { ...DEFAULT_SETTINGS, sessionOrder: ["b", "a"] } }, "a file with only the order is valid and silent");
  const bad = parseSettingsFile('{"palette":"light","sessionOrder":"x"}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "the valid palette survives");
  assert.ok(bad.warning, "one fixed warning");
  assert.ok(!bad.warning!.includes("light"), "the warning never carries file content");
  assert.deepEqual(parseSettingsFile('{"alertDelay":"5","sessionOrder":["a",5]}').settings, { ...DEFAULT_SETTINGS, alertDelay: "5" }, "the valid delay survives");
  assert.deepEqual(parseSettingsFile('{"sessionOrder":["a","b","a"]}').settings.sessionOrder, ["a", "b"], "the file parser dedupes");
  assert.equal(parseSettingsFile('{"sessionOrder":["a","b","a"]}').warning, undefined, "dedupe is not a warning");
  const big = parseSettingsFile(JSON.stringify({ sessionOrder: Array.from({ length: 201 }, (_, i) => `s${i}`) }));
  assert.deepEqual(big.settings.sessionOrder, []);
  assert.ok(big.warning && !big.warning.includes("s0"), "the warning never carries a session name");
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.sessionOrder, [], "an old file gets the empty order");
  assert.equal(old.warning, undefined);
  const p1 = parseSettingsFile('{"sessionOrder":["a","b"]}');
  const p2 = parseSettingsFile('{"sessionOrder":["a","b"]}');
  assert.ok(p1.settings.sessionOrder !== p2.settings.sessionOrder, "two parses do not share one array");
  assert.throws(() => (p1.settings.sessionOrder as unknown as string[]).push("x"), "each parse result is frozen");
});

// --- settings.put groundwork: the validator table (PUT_TABLE) ------------------------------------

test("isPutKey/validPut: prototype keys are refused; usageAlert validates exactly {on: boolean}", () => {
  assert.equal(validPut("__proto__", { on: true }, { nowMs: 0 }), undefined);
  assert.equal(validPut("constructor", { on: true }, { nowMs: 0 }), undefined);
  assert.equal(validPut("toString", { on: true }, { nowMs: 0 }), undefined);
  assert.equal(validPut(5, { on: true }, { nowMs: 0 }), undefined);
  assert.equal(validPut(undefined, { on: true }, { nowMs: 0 }), undefined);
  assert.equal(validPut("usageAlert", "x", { nowMs: 0 }), undefined, "a non-object value");
  const okT = validPut("usageAlert", { on: true }, { nowMs: 0 });
  const okF = validPut("usageAlert", { on: false }, { nowMs: 0 });
  assert.deepEqual(okT, { key: "usageAlert", value: { on: true } });
  assert.deepEqual(okF, { key: "usageAlert", value: { on: false } });
  assert.throws(() => (okT!.value as { on: boolean }).on = false, "the validated value is frozen");
  for (const bad of [{ on: "yes" }, {}, { on: true, x: 1 }, [], true, { on: 1 }, null]) {
    assert.equal(validPut("usageAlert", bad, { nowMs: 0 }), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(DEFAULT_SETTINGS.usageAlert, { on: true }, "the table default");
  assert.throws(() => (DEFAULT_SETTINGS.usageAlert as { on: boolean }).on = false, "the default is frozen");
});

test("parseSettingsFile reads usageAlert independently; an old file loads silently", () => {
  const r = parseSettingsFile('{"usageAlert":{"on":false}}');
  assert.deepEqual(r, { settings: { ...DEFAULT_SETTINGS, usageAlert: { on: false } } }, "only the key, others at defaults, silent");
  const bad = parseSettingsFile('{"palette":"light","usageAlert":5}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "the valid palette survives, only usageAlert resets");
  assert.ok(bad.warning, "one warning");
  assert.ok(!bad.warning!.includes("light"), "no content echo");
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings, { ...DEFAULT_SETTINGS, palette: "contrast" }, "an old file gets the table default silently");
  assert.equal(old.warning, undefined);
  assert.equal(parseSettingsFile('{"alertDelay":"5"}').settings.usageAlert.on, true, "the default is on");
});

// --- quickReplies (quick replies spec, Q1) --------------------------------------------------------

test("parseSettingsFile reads quickReplies independently; the default is the starters", () => {
  assert.deepEqual(DEFAULT_SETTINGS.quickReplies, STARTER_QUICK_REPLIES, "the starters by default");
  const r = parseSettingsFile('{"quickReplies":[]}');
  assert.deepEqual(r, { settings: { ...DEFAULT_SETTINGS, quickReplies: [] } }, "[] is distinct from missing, silent");
  const bad = parseSettingsFile('{"palette":"light","quickReplies":"x"}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light", quickReplies: STARTER_QUICK_REPLIES }, "only the key resets, the palette survives");
  assert.ok(bad.warning && !bad.warning.includes("light"), "one warning, no content echo");
  const tooMany = parseSettingsFile(JSON.stringify({ quickReplies: Array.from({ length: 13 }, (_, i) => `r${i}`) }));
  assert.deepEqual(tooMany.settings, { ...DEFAULT_SETTINGS, quickReplies: STARTER_QUICK_REPLIES }, "13 entries reset to the starters");
  assert.ok(tooMany.warning && !tooMany.warning.includes("r0"), "no reply text in the warning");
  const dup = parseSettingsFile('{"quickReplies":["yes"," yes ","no"]}');
  assert.deepEqual(dup.settings.quickReplies, ["yes", "no"], "the file parser drops duplicates silently");
  assert.equal(dup.warning, undefined);
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.quickReplies, STARTER_QUICK_REPLIES, "an old file gets the starters silently");
});

test("validPut quickReplies: strict on the wire, dedupe in the file", () => {
  assert.deepEqual(validPut("quickReplies", ["a", "a"], { nowMs: 0 }), undefined, "a duplicate is refused (no file flag)");
  assert.deepEqual(validPut("quickReplies", ["yes", " yes "], { nowMs: 0, file: true })!.value, ["yes"], "the file parser dedupes");
  assert.equal(validPut("quickReplies", ["!ls"], { nowMs: 0 }), undefined, "a shell escape never validates");
});

// --- snooze and quiet hours (snooze spec, N1) -----------------------------------------------------

test("parseSettingsFile reads snooze and quietHours; the past and far future load as 0 silently", () => {
  const past = parseSettingsFile('{"snooze":{"until":123}}');
  assert.deepEqual(past.settings.snooze, { until: 0 }, "a past until normalises to 0");
  assert.equal(past.warning, undefined, "silently: normalisation is not corruption");
  const far = parseSettingsFile(JSON.stringify({ snooze: { until: Date.now() + 8 * 24 * 3600_000 } }));
  assert.deepEqual(far.settings.snooze, { until: 0 }, "over 7 days normalises to 0");
  assert.equal(far.warning, undefined);
  const bad = parseSettingsFile('{"palette":"light","snooze":"x"}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "only the key resets, the palette survives");
  assert.ok(bad.warning && !bad.warning.includes("light"), "one warning, no content echo");
  const onlyQuiet = parseSettingsFile('{"quietHours":{"on":true,"from":0,"to":960,"tz":"UTC"}}');
  assert.deepEqual(onlyQuiet, { settings: { ...DEFAULT_SETTINGS, quietHours: { on: true, from: 0, to: 960, tz: "UTC" } } }, "only quietHours is valid and silent");
  assert.deepEqual(DEFAULT_SETTINGS.snooze, { until: 0 });
  assert.deepEqual(DEFAULT_SETTINGS.quietHours, { on: false, from: 1320, to: 420, tz: "UTC" });
  assert.deepEqual(validPut("snooze", { until: 0 }, { nowMs: 1_700_000_000_000 })!.value, { until: 0 }, "0 is a valid put");
  assert.equal(validPut("quietHours", { on: true, from: 0, to: 961, tz: "UTC" }, { nowMs: 0 }), undefined, "a 17 h window is refused");
});

// --- backgrounds (terminal backgrounds spec, T1) ------------------------------------------------------

test("parseSettingsFile reads backgrounds independently; an invalid one resets only that key", () => {
  const r = parseSettingsFile('{"palette":"light","backgrounds":{"default":{"kind":"none"},"sessions":{"a":{"kind":"preset","id":9,"dim":"medium"}}}}');
  assert.deepEqual(r.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "only the key resets, the palette survives");
  assert.ok(r.warning, "the one fixed warning");
  assert.ok(!r.warning!.includes("preset"), "no content echo");
  const ok = parseSettingsFile('{"backgrounds":{"default":{"kind":"preset","id":2,"dim":"strong"},"sessions":{"sess-a":{"kind":"image","v":"0123456789abcdef","dim":"subtle"}}}}');
  assert.equal(ok.warning, undefined, "a valid value loads silently");
  assert.equal(ok.settings.backgrounds.default.kind, "preset");
  assert.ok(Object.hasOwn(ok.settings.backgrounds.sessions, "sess-a"), "the session entry is kept");
  const entry = ok.settings.backgrounds.sessions["sess-a"]!;
  assert.equal(entry.kind, "image");
  if (entry.kind === "image") assert.equal(entry.v, "0123456789abcdef");
  assert.equal(Object.getPrototypeOf(ok.settings.backgrounds.sessions), null, "the file value revalidates into the null-prototype map");
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.backgrounds, DEFAULT_BACKGROUNDS, "an old file gets the default silently");
  assert.equal(old.warning, undefined);
  assert.deepEqual(DEFAULT_SETTINGS.backgrounds, DEFAULT_BACKGROUNDS, "the table default is wired in");
  assert.deepEqual(DEFAULT_SETTINGS.backgrounds, JSON.parse(JSON.stringify(DEFAULT_SETTINGS.backgrounds)), "JSON round trips");
});

test("putEqual(backgrounds) ignores session key order; auditPut counts the entries", () => {
  const a = validBackgrounds({ default: { kind: "none" }, sessions: { "s-b": { kind: "none" }, "s-a": { kind: "preset", id: 1, dim: "subtle" } } });
  const b = validBackgrounds({ default: { kind: "none" }, sessions: { "s-a": { kind: "preset", id: 1, dim: "subtle" }, "s-b": { kind: "none" } } });
  assert.ok(a && b);
  assert.ok(putEqual("backgrounds", a, b), "a different key order is the same value");
  const dropped = validBackgrounds({ default: { kind: "none" }, sessions: { "s-b": { kind: "none" } } });
  assert.ok(dropped);
  assert.equal(putEqual("backgrounds", a, dropped), false, "a dropped entry is a change");
  const v = validBackgrounds({
    default: { kind: "image", v: "0123456789abcdef", dim: "medium" },
    sessions: { s1: { kind: "none" }, s2: { kind: "preset", id: 4, dim: "strong" } },
  })!;
  assert.deepEqual(auditPut("backgrounds", v), { count: 2 });
});

// --- sessionIcons (session icon spec, lc126-b1) -----------------------------------------------------

test("lc126: validPut sessionIcons keeps valid entries; parseSettingsFile reads it independently", () => {
  const V = "0123456789abcdef";
  const ok = validPut("sessionIcons", { "sess-a": V }, { nowMs: 0 });
  assert.ok(ok !== undefined && ok.key === "sessionIcons", "validPut accepts sessionIcons");
  const val = ok!.value as Record<string, string>;
  assert.equal(val["sess-a"], V);
  assert.equal(Object.getPrototypeOf(val), null, "the validated map is null-prototype");
  assert.ok(Object.isFrozen(val), "the validated value is frozen");
  assert.equal(validPut("sessionIcons", { "sess-a": "XYZ" }, { nowMs: 0 }), undefined, "a bad picture id is refused");
  assert.equal(validPut("sessionIcons", Object.fromEntries(Array.from({ length: SESSION_ICONS_MAX + 1 }, (_, i) => [`sess-${i}`, V])), { nowMs: 0 }), undefined, "65 entries are refused");
  const r = parseSettingsFile('{"palette":"light","sessionIcons":{"sess-a":"0123456789abcdef"}}');
  assert.equal(r.warning, undefined, "a valid value loads silently");
  assert.equal(r.settings.palette, "light");
  assert.equal(r.settings.sessionIcons["sess-a"], V);
  assert.equal(Object.getPrototypeOf(r.settings.sessionIcons), null, "the file value revalidates into the null-prototype map");
  const bad = parseSettingsFile('{"palette":"light","sessionIcons":{"sess-a":"nope"}}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "only sessionIcons resets");
  assert.ok(bad.warning, "the one fixed warning");
  assert.deepEqual(DEFAULT_SETTINGS.sessionIcons, DEFAULT_SESSION_ICONS, "the table default is wired in");
  assert.equal(parseSettingsFile('{"palette":"contrast"}').warning, undefined, "an old file gets the default silently");
});

test("lc126: putEqual(sessionIcons) ignores key order; auditPut counts the entries", () => {
  const V = "0123456789abcdef";
  const a = validPut("sessionIcons", { "s-b": V, "s-a": V }, { nowMs: 0 })!;
  const b = validPut("sessionIcons", { "s-a": V, "s-b": V }, { nowMs: 0 })!;
  assert.ok(putEqual("sessionIcons", a.value, b.value), "a different key order is the same value");
  const c = validPut("sessionIcons", { "s-a": V }, { nowMs: 0 })!;
  assert.equal(putEqual("sessionIcons", a.value, c.value), false, "a dropped entry is a change");
  assert.deepEqual(auditPut("sessionIcons", a.value), { count: 2 });
});

// --- quotaGuard (quota guard spec, T2) -------------------------------------------------------------

test("validPut quotaGuard: exactly {on: boolean, percent: one of the chips}", () => {
  const ok = validPut("quotaGuard", { on: false, percent: 99 }, { nowMs: 0 });
  assert.deepEqual(ok, { key: "quotaGuard", value: { on: false, percent: 99 } });
  assert.throws(() => (ok!.value as { on: boolean }).on = true, "the validated value is frozen");
  for (const bad of [{ on: true, percent: 96 }, { on: "yes", percent: 97 }, { on: true }, { on: true, percent: 97, x: 1 }, [], null, "x", 5]) {
    assert.equal(validPut("quotaGuard", bad, { nowMs: 0 }), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(DEFAULT_SETTINGS.quotaGuard, { on: true, percent: 97 }, "the table default");
  assert.throws(() => (DEFAULT_SETTINGS.quotaGuard as { on: boolean }).on = false, "the default is frozen");
});

test("parseSettingsFile reads quotaGuard independently; an invalid one resets only that key", () => {
  const r = parseSettingsFile('{"quotaGuard":{"on":false,"percent":90}}');
  assert.deepEqual(r, { settings: { ...DEFAULT_SETTINGS, quotaGuard: { on: false, percent: 90 } } }, "only the key, others at defaults, silent");
  const bad = parseSettingsFile('{"palette":"light","quotaGuard":{"on":true,"percent":96}}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "the valid palette survives, only quotaGuard resets");
  assert.ok(bad.warning, "the one fixed warning");
  assert.ok(!bad.warning!.includes("light"), "no content echo");
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.quotaGuard, { on: true, percent: 97 }, "an old file gets the default silently");
  assert.equal(old.warning, undefined);
});

// --- quotaFailover (provider failover spec, lc42 T2) ----------------------------------------------

test("validPut quotaFailover: exactly one of FAILOVERS; default return", () => {
  assert.deepEqual(validPut("quotaFailover", "stay", { nowMs: 0 }), { key: "quotaFailover", value: "stay" });
  assert.deepEqual(validPut("quotaFailover", "off", { nowMs: 0 }), { key: "quotaFailover", value: "off" });
  assert.deepEqual(validPut("quotaFailover", "return", { nowMs: 0 }), { key: "quotaFailover", value: "return" });
  for (const bad of ["STAY", "", 1, null, undefined, true, ["stay"], { mode: "stay" }, {}, "__proto__"] as unknown[]) {
    assert.equal(validPut("quotaFailover", bad, { nowMs: 0 }), undefined, `refused: ${JSON.stringify(bad)}`);
  }
  assert.equal(validPut("quotaFailover", JSON.parse('"__proto__"'), { nowMs: 0 }), undefined);
  assert.equal(DEFAULT_SETTINGS.quotaFailover, "return", "the table default");
});

test("parseSettingsFile reads quotaFailover independently; an old file loads silently", () => {
  const r = parseSettingsFile('{"quotaFailover":"stay"}');
  assert.deepEqual(r, { settings: { ...DEFAULT_SETTINGS, quotaFailover: "stay" } }, "only the key, others at defaults, silent");
  // a file without the key yields the default
  assert.equal(parseSettingsFile('{"palette":"light"}').settings.quotaFailover, "return");
  // an existing file with only quotaGuard still loads, silently
  const guard = parseSettingsFile('{"quotaGuard":{"on":false,"percent":90}}');
  assert.deepEqual(guard.settings, { ...DEFAULT_SETTINGS, quotaGuard: { on: false, percent: 90 } });
  assert.equal(guard.settings.quotaFailover, "return");
  assert.equal(guard.warning, undefined, "no warning: quotaGuard is still exactly {on, percent}");
  // an invalid value resets only that key, with the one fixed warning
  const bad = parseSettingsFile('{"palette":"light","quotaFailover":"STAY"}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "the valid palette survives, only quotaFailover resets");
  assert.ok(bad.warning, "the one fixed warning");
  assert.ok(!bad.warning!.includes("STAY"), "no content echo");
});

// --- budgets [lc55] ---
test("budgets: the default is empty, an old file loads silently, a bad value resets only that key", () => {
  assert.deepEqual(DEFAULT_SETTINGS.budgets, { sessions: {} });
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.budgets, { sessions: {} });
  assert.equal(old.warning, undefined);
  const good = parseSettingsFile('{"palette":"light","budgets":{"sessions":{"alpha":{"limit":25.5}}}}');
  assert.equal(good.warning, undefined);
  assert.equal(good.settings.budgets.sessions.alpha.limit, 25.5);
  const badOne = parseSettingsFile('{"palette":"light","budgets":{"sessions":{"alpha":{"limit":0}}}}');
  assert.equal(badOne.settings.palette, "light");
  assert.deepEqual(badOne.settings.budgets, { sessions: {} });
  assert.ok(badOne.warning);
});

test("budgets: a future until in the file drops only the until, on the wire it refuses the put", () => {
  const f = parseSettingsFile('{"budgets":{"sessions":{"alpha":{"limit":5,"until":"2999-01"},"beta":{"limit":7}}}}');
  assert.equal(f.warning, undefined);
  assert.deepEqual(f.settings.budgets.sessions.alpha, { limit: 5 });
  assert.equal(f.settings.budgets.sessions.beta.limit, 7);
  assert.equal(validPut("budgets", { sessions: { alpha: { limit: 5, until: "2999-01" } } }, { nowMs: Date.now() }), undefined);
  assert.ok(validPut("budgets", { sessions: { alpha: { limit: 5 } } }, { nowMs: Date.now() }) !== undefined);
});

test("budgets: equal ignores key order, audit counts only", () => {
  const a = { sessions: { a: { limit: 1 }, b: { limit: 2, until: "2026-01" } } };
  const b = { sessions: { b: { limit: 2, until: "2026-01" }, a: { limit: 1 } } };
  assert.equal(putEqual("budgets", a, b), true);
  assert.equal(putEqual("budgets", a, { sessions: { a: { limit: 1 }, b: { limit: 2 } } }), false);
  assert.deepEqual(auditPut("budgets", a), { count: 2 });
});

// --- lc63 T0b: legacy palette ids in the file are mapped SILENTLY (permanent) ------------

test("[lc63] parseSettingsFile: legacy teal/graphite map to dark with NO warning; nope still warns", () => {
  for (const legacy of ["teal", "graphite"]) {
    const r = parseSettingsFile(JSON.stringify({ palette: legacy }));
    assert.deepEqual(r, { settings: { ...DEFAULT_SETTINGS, palette: "dark" } }, legacy);
    assert.equal(r.warning, undefined, `no warning for ${legacy}`);
  }
  const r2 = parseSettingsFile('{"palette":"teal","alertDelay":"15"}');
  assert.deepEqual(r2, { settings: { ...DEFAULT_SETTINGS, palette: "dark", alertDelay: "15" } }, "other keys survive the legacy palette");
  const bad = parseSettingsFile('{"palette":"nope"}');
  assert.deepEqual(bad.settings, DEFAULT_SETTINGS, "unknown falls back to the default (auto)");
  assert.ok(bad.warning, "unknown still warns");
});

// --- lc63 T6: the default palette is auto; stored dark stays dark ----------------------------

test("[lc63 T6] default palette auto; a stored dark stays dark; a stored teal stays readable as dark", () => {
  assert.equal(DEFAULT_SETTINGS.palette, "auto");
  assert.deepEqual(parseSettingsFile('{"palette":"dark"}'), { settings: { ...DEFAULT_SETTINGS, palette: "dark" } }, "stored dark is NOT reset to auto");
  assert.deepEqual(parseSettingsFile('{"palette":"teal"}'), { settings: { ...DEFAULT_SETTINGS, palette: "dark" } }, "stored teal reads as dark");
  assert.deepEqual(parseSettingsFile("{}"), { settings: DEFAULT_SETTINGS }, "no palette key -> auto");
  assert.equal(parseSettingsFile('{"alertDelay":"5"}').settings.palette, "auto");
});

// --- lc85-e2 team presets ---------------------------------------------------------------------------
import { TEAM_PRESETS_MAX } from "./teampresets.ts";

test("lc85-e2 teamPresets: default [], strict put, audit count only, equal and round trip", () => {
  assert.deepEqual(DEFAULT_SETTINGS.teamPresets, []);
  assert.equal(TEAM_PRESETS_MAX, 12);
  assert.deepEqual(validPut("teamPresets", [], { nowMs: 0 }), { key: "teamPresets", value: [] });
  const one = { name: "Everyday development", roles: ["frontend", "backend"], models: { lead: "radius/kimi-k3.1-pro", backend: "ollama-cloud/deepseek-v4.1-flash" } };
  const ok = validPut("teamPresets", [one], { nowMs: 0 });
  assert.deepEqual(ok, { key: "teamPresets", value: [one] });
  assert.throws(() => (ok!.value as unknown as unknown[]).push({}), "the validated value is frozen");
  for (const bad of [
    {}, "x", null, [one, one],
    [{ name: "", roles: ["a"] }], [{ name: "x".repeat(41), roles: ["a"] }],
    [{ name: "A", roles: [] }], [{ name: "A", roles: ["lead"] }], [{ name: "A", roles: ["a"], x: 1 }],
    [{ name: "A", roles: ["a"], models: {} }], [{ name: "A", roles: ["a"], models: { a: "bad id" } }],
    Array.from({ length: 13 }, (_, i) => ({ name: `T${i}`, roles: ["a"] })),
  ]) {
    assert.equal(validPut("teamPresets", bad, { nowMs: 0 }), undefined, JSON.stringify(bad).slice(0, 80));
  }
  const v = validPut("teamPresets", [one, { name: "Smoke", roles: ["tests"] }], { nowMs: 0 })!.value;
  assert.deepEqual(auditPut("teamPresets", v), { count: 2 }, "count only, never names, roles or models");
  assert.equal(putEqual("teamPresets", v, validPut("teamPresets", [one, { name: "Smoke", roles: ["tests"] }], { nowMs: 0 })!.value), true);
  assert.equal(putEqual("teamPresets", v, validPut("teamPresets", [{ name: "Smoke", roles: ["tests"] }, one], { nowMs: 0 })!.value), false, "order is part of the value");
  assert.equal(putEqual("teamPresets", v, validPut("teamPresets", [one], { nowMs: 0 })!.value), false);
});

test("lc85-e2 teamPresets: file parse keeps valid presets, an invalid one resets only that key, old file silent", () => {
  const one = { name: "Everyday development", roles: ["frontend", "backend"], models: { lead: "radius/kimi-k3.1-pro" } };
  const text = JSON.stringify({ palette: "light", teamPresets: [one] });
  const r = parseSettingsFile(text);
  assert.equal(r.warning, undefined);
  assert.deepEqual(r.settings.teamPresets, [one]);
  assert.equal(r.settings.palette, "light");
  // survives the settings round trip: write out, read back, same value
  const again = parseSettingsFile(JSON.stringify({ teamPresets: r.settings.teamPresets }));
  assert.equal(again.warning, undefined);
  assert.deepEqual(again.settings.teamPresets, [one]);
  const bad = parseSettingsFile('{"palette":"light","teamPresets":[{"name":"A","roles":["lead"]}]}');
  assert.equal(bad.settings.palette, "light", "the valid palette survives");
  assert.deepEqual(bad.settings.teamPresets, [], "only teamPresets resets");
  assert.ok(bad.warning && !bad.warning.includes("lead"), "one fixed warning, no content echo");
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.teamPresets, []);
  assert.equal(old.warning, undefined);
});

// --- lc90-t3 owner ----------------------------------------------------------------------------------
test("lc90-t3 owner: default empty, strict put, audit never echoes the name, equal, frozen", () => {
  assert.deepEqual(DEFAULT_SETTINGS.owner, { name: "", avatar: "" });
  assert.deepEqual(validPut("owner", { name: "", avatar: "" }, { nowMs: 0 }), { key: "owner", value: { name: "", avatar: "" } });
  const v = validPut("owner", { name: "Milo", avatar: "0123456789abcdef" }, { nowMs: 0 });
  assert.deepEqual(v, { key: "owner", value: { name: "Milo", avatar: "0123456789abcdef" } });
  assert.throws(() => { (v!.value as { name: string }).name = "x"; }, "the validated value is frozen");
  for (const bad of [null, "x", {}, { name: "Milo" }, { avatar: "" }, { name: "Milo", avatar: "", x: 1 }, { name: "a".repeat(41), avatar: "" }, { name: "a\u202Eb", avatar: "" }, { name: "", avatar: "bad" }]) {
    assert.equal(validPut("owner", bad, { nowMs: 0 }), undefined, JSON.stringify(bad).slice(0, 80));
  }
  const audit = auditPut("owner", v!.value);
  assert.equal(JSON.stringify(audit).includes("Milo"), false, "the audit never echoes the name");
  assert.equal(putEqual("owner", v!.value, { name: "Milo", avatar: "0123456789abcdef" }), true);
  assert.equal(putEqual("owner", v!.value, { name: "Milo", avatar: "" }), false);
  assert.equal(putEqual("owner", v!.value, { name: "", avatar: "0123456789abcdef" }), false);
});

test("lc90-t3 owner: file parse keeps a valid owner, a bad one resets only owner, old file loads silent", () => {
  const good = { palette: "light", owner: { name: "Milo", avatar: "0123456789abcdef" } };
  const r = parseSettingsFile(JSON.stringify(good));
  assert.equal(r.warning, undefined);
  assert.deepEqual(r.settings.owner, good.owner);
  assert.equal(r.settings.palette, "light");
  const bad = parseSettingsFile('{"palette":"light","owner":{"name":"a\\u202Eb","avatar":""}}');
  assert.equal(bad.settings.palette, "light", "the valid palette survives");
  assert.deepEqual(bad.settings.owner, { name: "", avatar: "" }, "only owner resets");
  assert.ok(bad.warning && !bad.warning.includes("Milo") && !bad.warning.includes("\\u202E"), "one fixed warning, no content echo");
  const badAvatar = parseSettingsFile('{"owner":{"name":"Milo","avatar":"nothex"}}');
  assert.deepEqual(badAvatar.settings.owner, { name: "", avatar: "" });
  const old = parseSettingsFile('{"palette":"contrast"}');
  assert.deepEqual(old.settings.owner, { name: "", avatar: "" });
  assert.equal(old.warning, undefined);
  const again = parseSettingsFile(JSON.stringify({ owner: r.settings.owner }));
  assert.equal(again.warning, undefined);
  assert.deepEqual(again.settings.owner, good.owner);
});


// --- decisionAlerts (lc113-a2): both switches default off, old files load silently ---

test("[lc113-a2] decisionAlerts defaults to both switches off and validates exactly {ask, result} booleans", () => {
  assert.deepEqual(DEFAULT_DECISION_ALERTS, { ask: false, result: false });
  assert.deepEqual(DEFAULT_SETTINGS.decisionAlerts, { ask: false, result: false });
  assert.throws(() => (DEFAULT_SETTINGS.decisionAlerts as { ask: boolean }).ask = true, "the default is frozen");
  assert.deepEqual(validPut("decisionAlerts", { ask: true, result: false }, { nowMs: 0 }), { key: "decisionAlerts", value: { ask: true, result: false } });
  assert.deepEqual(validPut("decisionAlerts", { ask: false, result: true }, { nowMs: 0 }), { key: "decisionAlerts", value: { ask: false, result: true } });
  const ok = validPut("decisionAlerts", { ask: true, result: true }, { nowMs: 0 })!;
  assert.throws(() => (ok.value as { ask: boolean }).ask = false, "validated value is frozen");
  for (const bad of [{}, { ask: true }, { result: true }, { ask: true, result: false, x: 1 }, { ask: 1, result: false }, { ask: true, result: "no" }, [], true, null, "on"]) {
    assert.equal(validPut("decisionAlerts", bad, { nowMs: 0 }), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(auditPut("decisionAlerts", { ask: true, result: false }), { ask: 1, result: 0 });
  assert.equal(putEqual("decisionAlerts", { ask: true, result: false }, { ask: true, result: false }), true);
  assert.equal(putEqual("decisionAlerts", { ask: true, result: false }, { ask: false, result: false }), false);
});

test("[lc113-a2] parseSettingsFile: 0.4.0-style files load with decisionAlerts off and silently; an invalid value resets only this key", () => {
  // an old file with the 0.4.0 keys still loads silently, new key at defaults
  const old = parseSettingsFile('{"palette":"contrast","alertDelay":"5","usageAlert":{"on":false},"quickReplies":["Yes"]}');
  assert.equal(old.warning, undefined);
  assert.deepEqual(old.settings.decisionAlerts, { ask: false, result: false });
  assert.equal(old.settings.palette, "contrast");
  assert.equal(old.settings.usageAlert.on, false);
  assert.deepEqual(parseSettingsFile('{"decisionAlerts":{"ask":true,"result":true}}').settings.decisionAlerts, { ask: true, result: true });
  assert.equal(parseSettingsFile('{"decisionAlerts":{"ask":true,"result":false}}').warning, undefined);
  const bad = parseSettingsFile('{"palette":"light","decisionAlerts":{"ask":"yes","result":false}}');
  assert.deepEqual(bad.settings, { ...DEFAULT_SETTINGS, palette: "light" }, "the valid palette survives, only decisionAlerts resets");
  assert.ok(bad.warning && bad.warning === parseSettingsFile('{"palette":"nope"}').warning, "one fixed warning without content");
  assert.equal(bad.warning!.includes("yes"), false);
  const extra = parseSettingsFile('{"decisionAlerts":{"ask":true,"result":false,"extra":1}}');
  assert.deepEqual(extra.settings.decisionAlerts, DEFAULT_DECISION_ALERTS);
  assert.ok(extra.warning);
});

// --- modelDefault (lc130-c): the Relay default model, unset until chosen ---

test("[lc130-c] modelDefault: default unset, strict three modes, audit the mode only, validated value frozen", () => {
  assert.deepEqual(DEFAULT_SETTINGS.modelDefault, { mode: "unset" });
  assert.throws(() => ((DEFAULT_SETTINGS.modelDefault as { mode: string }).mode = "pi"), "the default is frozen");
  assert.deepEqual(validPut("modelDefault", { mode: "unset" }, { nowMs: 0 }), { key: "modelDefault", value: { mode: "unset" } });
  assert.deepEqual(validPut("modelDefault", { mode: "pi" }, { nowMs: 0 }), { key: "modelDefault", value: { mode: "pi" } });
  const m = validPut("modelDefault", { mode: "model", ref: "local/llama-3:8b" }, { nowMs: 0 })!;
  assert.deepEqual(m, { key: "modelDefault", value: { mode: "model", ref: "local/llama-3:8b" } });
  assert.throws(() => ((m.value as { ref: string }).ref = "x/y"), "the validated value is frozen");
  for (const bad of [{ mode: "other" }, { mode: "unset", ref: "local/llama" }, { mode: "pi", x: 1 }, { mode: "model" }, { mode: "model", ref: "nope" }, { mode: "model", ref: "bad provider/x" }, "unset", null, [], 5, { ref: "local/llama" }]) {
    assert.equal(validPut("modelDefault", bad, { nowMs: 0 }), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(auditPut("modelDefault", { mode: "model", ref: "local/llama-3:8b" }), { mode: "model" }, "mode only, never the ref");
  assert.deepEqual(auditPut("modelDefault", { mode: "unset" }), { mode: "unset" });
  assert.equal(putEqual("modelDefault", { mode: "unset" }, { mode: "unset" }), true);
  assert.equal(putEqual("modelDefault", { mode: "unset" }, { mode: "pi" }), false);
  assert.equal(putEqual("modelDefault", { mode: "model", ref: "local/llama-3:8b" }, { mode: "model", ref: "local/llama-3:8b" }), true);
  assert.equal(putEqual("modelDefault", { mode: "model", ref: "local/llama-3:8b" }, { mode: "model", ref: "local/other" }), false);
});

test("[lc130-c] parseSettingsFile reads modelDefault; an invalid value resets only this key with one fixed warning; old files load silently", () => {
  const r = parseSettingsFile('{"palette":"light","modelDefault":{"mode":"model","ref":"local/llama-3:8b"}}');
  assert.equal(r.warning, undefined);
  assert.deepEqual(r.settings.modelDefault, { mode: "model", ref: "local/llama-3:8b" });
  assert.equal(r.settings.palette, "light");
  assert.deepEqual(parseSettingsFile('{"modelDefault":{"mode":"pi"}}').settings.modelDefault, { mode: "pi" });
  const bad = parseSettingsFile('{"palette":"light","modelDefault":{"mode":"model","ref":"bad ref"}}');
  assert.equal(bad.settings.palette, "light", "the valid palette survives");
  assert.deepEqual(bad.settings.modelDefault, { mode: "unset" }, "only modelDefault resets");
  assert.ok(bad.warning && !bad.warning.includes("bad ref"), "one fixed warning, no content echo");
  const old = parseSettingsFile('{"palette":"contrast","alertDelay":"5"}');
  assert.equal(old.warning, undefined);
  assert.deepEqual(old.settings.modelDefault, { mode: "unset" }, "an old file gets unset silently");
  const r2 = parseSettingsFile(JSON.stringify({ modelDefault: r.settings.modelDefault }));
  assert.equal(r2.warning, undefined);
  assert.deepEqual(r2.settings.modelDefault, r.settings.modelDefault);
});
