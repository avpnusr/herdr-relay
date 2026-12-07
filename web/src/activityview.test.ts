import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ActivityEvent } from "../../src/shared/activity.ts";
import { activityLabel, activityModel, drawerLabel, EMPTY_TEXT, emptyText } from "./activityview.ts";
import { tabHref } from "./route.ts";

const localAt = (offsetMin: number) => (ts: number) => { const d = new Date(ts + offsetMin * 60_000); return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() }; };
const tz120 = localAt(120);
const at = (y: number, mo: number, d: number, hh: number, mm: number) => Date.UTC(y, mo - 1, d, hh, mm) - 120 * 60_000; // a LOCAL time in the +120 zone
const ev = (seq: number, ts: number, over: Record<string, unknown> = {}): ActivityEvent => ({ v: 1, seq, ts, kind: "blocked", outcome: "pushed", session: "sess-a", tab: "w1:t1", pane: "w1:p1", ...over }) as ActivityEvent;
const NOW = at(2026, 12, 7, 12, 0);

test("two days: 23:30 and 00:10 local land in two groups with the right labels, newest first, times in the device's zone", () => {
  const m = activityModel([ev(1, at(2026, 12, 6, 23, 30)), ev(2, at(2026, 12, 7, 0, 10)), ev(3, at(2026, 12, 7, 9, 5))], 3, NOW, tz120);
  assert.deepEqual(m.days.map((d) => d.label), ["Today", "Yesterday"]);
  assert.deepEqual(m.days[0].rows.map((r) => [r.seq, r.time]), [[3, "09:05"], [2, "00:10"]]);
  assert.deepEqual(m.days[1].rows.map((r) => [r.seq, r.time]), [[1, "23:30"]]);
});

test("an older day is labelled with its date; an empty list gives no days", () => {
  assert.deepEqual(activityModel([ev(1, at(2026, 12, 1, 8, 0))], 1, NOW, tz120).days.map((d) => d.label), ["2026-12-01"]);
  assert.deepEqual(activityModel([], 0, NOW, tz120), { days: [] });
});

test("blocked/finished rows link to tabHref(session, tab) (percent-encoded); a usage row has no link and no session", () => {
  const m = activityModel([ev(1, NOW), ev(2, NOW, { kind: "finished" }), { v: 1, seq: 3, ts: NOW, kind: "usage", outcome: "pushed", window: "claude5h", pct: 90 } as ActivityEvent], 9, NOW, tz120);
  const rows = new Map(m.days[0].rows.map((r) => [r.seq, r]));
  assert.equal(rows.get(1)!.href, tabHref("sess-a", "w1:t1"));
  assert.equal(rows.get(1)!.href, "#/s/sess-a/t/w1%3At1");
  assert.equal(rows.get(2)!.text, "Finished, waiting for you");
  assert.equal(rows.get(3)!.href, undefined);
  assert.equal(rows.get(3)!.session, undefined);
  assert.equal(rows.get(3)!.text, "Claude 5-hour limit: 90 % used");
});

test("re-validation: a hand-made event whose session is `a/b` or whose tab is invalid gets NO link", () => {
  const m = activityModel([ev(1, NOW, { session: "a/b" }), ev(2, NOW, { tab: "x y/../z" }), ev(3, NOW, { session: "..", tab: "w1:t1" })], 9, NOW, tz120);
  for (const r of m.days[0].rows) assert.equal(r.href, undefined, String(r.seq));
});

test("tag: undefined for pushed, the two fixed strings for held-back rows", () => {
  const m = activityModel([ev(1, NOW), ev(2, NOW, { outcome: "snooze" }), ev(3, NOW, { outcome: "quiet_hours" })], 9, NOW, tz120);
  const tags = new Map(m.days[0].rows.map((r) => [r.seq, r.tag]));
  assert.equal(tags.get(1), undefined);
  assert.equal(tags.get(2), "held back: snooze");
  assert.equal(tags.get(3), "held back: quiet hours");
});

test("dividerAfterSeq: 3 new + 2 seen -> the oldest new seq; none new -> undefined; all new -> undefined; missing cursor (seenUpTo = newest) -> undefined", () => {
  const evs = [1, 2, 3, 4, 5].map((n) => ev(n, NOW + n));
  assert.equal(activityModel(evs, 2, NOW, tz120).dividerAfterSeq, 3);
  assert.equal(activityModel(evs, 5, NOW, tz120).dividerAfterSeq, undefined);
  assert.equal(activityModel(evs, 0, NOW, tz120).dividerAfterSeq, undefined);
  assert.equal(activityModel(evs, 5, NOW, tz120).dividerAfterSeq, undefined, "the missing-cursor case: seenUpTo = newest");
});

test("emptyText mentions push ONLY when the server says it is unavailable", () => {
  assert.equal(emptyText("unavailable"), `${EMPTY_TEXT} (Needs push to be set up.)`);
  for (const s of ["on", "off", "denied", "needs-install", "unsupported", "error"]) assert.equal(emptyText(s), EMPTY_TEXT, s);
  assert.doesNotMatch(EMPTY_TEXT, /push/i);
});

test("activityLabel / drawerLabel: 0 -> the plain texts ('Sessions and agents' is today's label), counts otherwise; negative, float and NaN -> plain", () => {
  assert.equal(activityLabel(0), "activity");
  assert.equal(activityLabel(3), "activity, 3 new");
  assert.equal(drawerLabel(0), "Sessions and agents");
  assert.equal(drawerLabel(1), "Sessions and agents, 1 new in activity");
  assert.equal(drawerLabel(12), "Sessions and agents, 12 new in activity");
  for (const bad of [-1, NaN, 1.5, Infinity]) { assert.equal(activityLabel(bad), "activity"); assert.equal(drawerLabel(bad), "Sessions and agents"); }
});

test("source: ActivityView.tsx and activityview.ts have no style=, innerHTML or dangerouslySetInnerHTML; the divider is a plain <li> without role=separator; the view test ids exist", () => {
  for (const f of ["ActivityView.tsx", "activityview.ts"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\sstyle=|innerHTML|dangerouslySetInnerHTML/, f);
  }
  const v = readFileSync(new URL("ActivityView.tsx", import.meta.url), "utf8");
  assert.match(v, /<li key=\{`d\$\{r\.seq\}`\} class="activity-divider" data-testid="activity-divider">New above<\/li>/);
  assert.doesNotMatch(v, /role="separator"/);
  for (const id of ["activity-view", "activity-row", "activity-empty", "activity-divider"]) assert.ok(v.includes(`"${id}"`), id);
  assert.match(v, /onViewMount\(\)/);
  assert.doesNotMatch(v, /onViewHead/, "the first head mounts the view; later heads are the plumbing's");
});
