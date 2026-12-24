// [lc94-p4a] Team record store and seeding: temp dirs only, injected uid/clock/facts, no herdr.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { createMemberStore, type SeedCatalogRole, type SeedLiveFacts, type SeedTeamState } from "./memberstore.ts";
import {
  AVATAR_IDS, parseRecord, type Member, type TeamRecord,
} from "../shared/members.ts";

const UID = process.getuid?.() ?? 0;
const NOW = 50_000;

const mk = () => {
  const root = tmpDir("hw-memberstore-");
  const teams = join(root, "teams");
  const logs: Array<{ event: string; fields: Record<string, string | number> }> = [];
  const clock = { t: NOW };
  const store = createMemberStore({ dir: teams, uid: UID, now: () => clock.t, log: (event, fields) => logs.push({ event, fields }) });
  return { root, teams, logs, clock, store };
};

const BASE = { dir: "/proj/shop", rev: 0 } as const;

const member = (over: Partial<Member> = {}): Member => ({
  key: "frontend", name: "Ada", avatar: "ada", role: "Frontend developer", access: "write",
  model: "claude-bridge/claude-sonnet-5-6", thinking: "high", prompt: { from: "persona", persona: "frontend-developer" },
  promptRev: 0, pane: "w1:p2", state: "active", joinedAt: 1000, ...over,
});

const record = (over: Partial<TeamRecord> = {}): TeamRecord => parseRecord({
  v: 1, session: "shop", dir: "/proj/shop", prefix: "shop", rev: 0, order: ["frontend"], sort: "manual",
  lead: { name: "Milo", avatar: "milo", pane: "w1:p1", rules: false },
  members: [member()], former: [], history: [], ...over,
})!;

const state = (over: Partial<SeedTeamState> = {}): SeedTeamState => ({
  prefix: "shop", leadPane: "w1:p1", leadTerminal: "term_lead", variant: "full", rename: {},
  roles: {
    frontend: { pane: "w1:p2", terminal: "term_f", model: "claude-bridge/claude-sonnet-5-6", started: 1000 },
    backend: { pane: "w1:p3", terminal: "term_b", model: "ollama-cloud/x", started: 2000 },
  },
  ...over,
});

const catalog = (over: SeedCatalogRole[] = []): SeedCatalogRole[] => [
  { key: "frontend", persona: "frontend-developer", thinking: "high", access: "write", model: "claude-bridge/default", available: true },
  { key: "backend", persona: "backend-developer", thinking: "medium", access: "write", model: "ollama-cloud/default", available: true },
  ...over,
];

const live = (over: Partial<SeedLiveFacts> = {}): SeedLiveFacts => ({
  panes: [
    { pane: "w1:p1", agent: "pi", name: "lead", matches: true, sessionFile: "/home/u/.pi/sessions/lead.jsonl" },
    { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true, sessionFile: "/home/u/.pi/sessions/f.jsonl" },
    { pane: "w1:p3", agent: "pi", name: "backend", piName: "shop.backend", matches: true, sessionFile: "/home/u/.pi/sessions/b.jsonl" },
  ],
  ...over,
});

const seedInput = (over: Partial<Parameters<ReturnType<typeof createMemberStore>["seed"]>[0]> = {}) => ({
  session: "shop", dir: "/proj/shop", createdSession: false, state: state(), catalog: catalog(), live: live(), ...over,
});

test("record read/write: missing, create, 0700/0600, atomic, rev+1, stale rev and other_project refused", () => {
  const f = mk();
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "missing" }, "missing teams dir");
  const oldUmask = process.umask(0o000);
  let created;
  try { created = f.store.write(record()); } finally { process.umask(oldUmask); }
  assert.equal(created.ok, true);
  assert.equal((created as any).record.rev, 1, "base 0 -> stored rev 1");
  const dir = join(f.teams, "shop");
  assert.equal(lstatSync(f.teams).mode & 0o777, 0o700, "teams dir 0700");
  assert.equal(lstatSync(dir).mode & 0o777, 0o700, "session dir 0700");
  assert.equal(lstatSync(join(dir, "record.json")).mode & 0o777, 0o600, "record 0600");
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no temp left");
  assert.deepEqual(readFileSync(join(dir, "record.json"), "utf8"), `${JSON.stringify(created.record)}\n`, "JSON + LF");
  assert.deepEqual(f.store.read("shop"), { ok: true, record: created.record });
  assert.deepEqual(f.store.read("shop", "/proj/shop"), { ok: true, record: created.record });
  const other = f.store.read("shop", "/other/project");
  assert.equal(other.ok, false);
  assert.equal((other as any).code, "other_project");
  assert.deepEqual((other as any).record, created.record, "other_project still returns the record");
  const upd = f.store.write({ ...created.record, order: ["frontend"], rev: created.record.rev });
  assert.equal(upd.ok, true);
  assert.equal((upd as any).record.rev, 2, "rev + 1");
  const stale = f.store.write({ ...created.record, rev: 1 });
  assert.deepEqual(stale, { ok: false, code: "changed" }, "stale rev refused");
  assert.deepEqual((f.store.read("shop") as any).record.rev, 2, "stale did not write");
  assert.deepEqual(f.store.write(record({ session: "other", rev: 3 })), { ok: false, code: "changed" }, "create must start at rev 0");
  assert.deepEqual(f.store.read("other"), { ok: false, code: "missing" }, "failed create writes nothing");
  assert.deepEqual(f.store.write({ ...created.record, rev: 2, dir: "/other" }), { ok: false, code: "other_project" }, "never replace another project's record");
  assert.deepEqual(f.store.write(record({ session: "bad session" })), { ok: false, code: "bad" }, "bad record refused");
  assert.deepEqual(f.store.read("bad/session"), { ok: false, code: "missing" }, "bad session read never builds a path");
  assert.deepEqual(f.store.write({ ...created.record, rev: 9 }), { ok: false, code: "changed" }, "creating over missing with nonzero rev? existing -> changed");
});

test("record read: corrupt file/symlink/mode/uid/size is never overwritten; a write answers corrupt", () => {
  const f = mk();
  f.store.write(record());
  const file = join(f.teams, "shop", "record.json");
  const before = readFileSync(file);
  writeFileSync(file, "{broken");
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "corrupt" });
  assert.deepEqual(f.store.write(record()), { ok: false, code: "corrupt" }, "corrupt is never overwritten");
  assert.equal(readFileSync(file, "utf8"), "{broken", "broken bytes kept");
  writeFileSync(file, before);
  const good = f.store.read("shop");
  assert.equal(good.ok, true);
  // mode bad
  chmodSync(file, 0o644);
  try {
    assert.deepEqual(f.store.read("shop"), { ok: false, code: "corrupt" }, "group-readable record refused");
  } finally { chmodSync(file, 0o600); }
  // symlink
  const target = join(f.root, "target.json");
  writeFileSync(target, before);
  unlinkSync(file);
  symlinkSync(target, file);
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "corrupt" }, "symlink record refused");
  assert.deepEqual(f.store.write(record()), { ok: false, code: "corrupt" });
  assert.equal(readFileSync(target, "utf8"), before.toString(), "symlink target untouched");
  unlinkSync(file); writeFileSync(file, before, { mode: 0o600 });
  // foreign uid (injected)
  const foreign = createMemberStore({ dir: f.teams, uid: UID + 1, now: () => NOW });
  assert.deepEqual(foreign.read("shop"), { ok: false, code: "corrupt" }, "foreign owner refused");
  // oversize
  writeFileSync(file, "x".repeat(256 * 1024 + 1), { mode: 0o600 });
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "corrupt" });
  assert.deepEqual(f.store.write(record()), { ok: false, code: "corrupt" });
  // corrupt read logged fixed reasons only
  assert.ok(f.logs.some((l) => l.event === "members_read_failed" && l.fields.reason === "corrupt"));
  assert.equal(JSON.stringify(f.logs).includes("shop"), false, "logs never echo the session");
});

test("role text files: write/read/delete under prompts/<key>.md, modes, validation, path safety, corrupt and symlink", () => {
  const f = mk();
  assert.deepEqual(f.store.readText("shop", "frontend"), { ok: false, code: "missing" });
  assert.deepEqual(f.store.writeText("shop", "frontend", "# Role\nYou build the UI.\n", BASE), { ok: true });
  const dir = join(f.teams, "shop", "prompts");
  const file = join(dir, "frontend.md");
  assert.equal(lstatSync(dir).mode & 0o777, 0o700, "prompts dir 0700");
  assert.equal(lstatSync(file).mode & 0o777, 0o600, "role text 0600");
  assert.deepEqual(f.store.readText("shop", "frontend"), { ok: true, text: "# Role\nYou build the UI.\n" });
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no temp left");
  // bad args never touch a path
  assert.deepEqual(f.store.writeText("../shop", "frontend", "x", BASE), { ok: false, code: "bad" });
  assert.deepEqual(f.store.writeText("shop", "../frontend", "x", BASE), { ok: false, code: "bad" });
  assert.deepEqual(f.store.writeText("shop", "lead", "x", BASE), { ok: false, code: "bad" }, "lead has no member prompt");
  assert.deepEqual(f.store.readText("shop", "Bad Key"), { ok: false, code: "bad" });
  assert.deepEqual(f.store.deleteText("shop", "Bad Key"), { ok: false, code: "bad" });
  // checkRoleText reasons surface
  const empty = f.store.writeText("shop", "frontend", "   \n", BASE);
  assert.equal(empty.ok, false);
  assert.equal((empty as any).why, "empty");
  const tag = f.store.writeText("shop", "frontend", "one\n</addendum>", BASE);
  assert.equal(tag.ok, false);
  assert.equal((tag as any).why, "tag");
  assert.equal((tag as any).line, 2);
  assert.equal(f.store.writeText("shop", "frontend", "x".repeat(16_001), BASE).ok, false);
  assert.equal(f.store.writeText("shop", "frontend", "a\r\nb", BASE).ok, false);
  assert.deepEqual(f.store.readText("shop", "frontend"), { ok: true, text: "# Role\nYou build the UI.\n" }, "failed writes keep the old text");
  // corrupt file variants
  writeFileSync(file, "bad\r\n", { mode: 0o600 });
  assert.deepEqual(f.store.readText("shop", "frontend"), { ok: false, code: "corrupt" }, "CR refused on read");
  chmodSync(file, 0o644);
  assert.deepEqual(f.store.readText("shop", "frontend"), { ok: false, code: "corrupt" }, "mode checked");
  chmodSync(file, 0o600);
  unlinkSync(file);
  const target = join(f.root, "role-target.md");
  writeFileSync(target, "# target\n", { mode: 0o600 });
  symlinkSync(target, file);
  assert.deepEqual(f.store.readText("shop", "frontend"), { ok: false, code: "corrupt" }, "symlink refused");
  // delete removes the symlink, not its target; missing delete is idempotent
  assert.deepEqual(f.store.deleteText("shop", "frontend"), { ok: true });
  assert.equal(readFileSync(target, "utf8"), "# target\n", "target untouched");
  assert.deepEqual(f.store.deleteText("shop", "frontend"), { ok: true }, "missing is ok");
  assert.equal(f.store.readText("shop", "frontend").ok, false);
});

test("seed: catalog roles matching live panes become members; persona/tools/thinking catalogue, model state, fixed person, B12 marker, lead rules", () => {
  const f = mk();
  const r = f.store.seed(seedInput());
  assert.equal(r.ok, true);
  assert.equal((r as any).seeded, true);
  const rec = (r as any).record as TeamRecord;
  assert.equal(rec.session, "shop");
  assert.equal(rec.dir, "/proj/shop");
  assert.equal(rec.prefix, "shop");
  assert.equal(rec.rev, 1);
  assert.equal(rec.sort, "manual");
  assert.deepEqual(rec.order, ["frontend", "backend"]);
  assert.deepEqual(rec.former, []);
  assert.deepEqual(rec.history, []);
  assert.deepEqual(rec.lead, { name: "Milo", avatar: "milo", pane: "w1:p1", sessionFile: "/home/u/.pi/sessions/lead.jsonl", rules: false });
  assert.equal(rec.members.length, 2);
  assert.deepEqual(rec.members[0], {
    key: "frontend", name: "Ada", avatar: "ada", role: "Frontend developer", access: "write",
    model: "claude-bridge/claude-sonnet-5-6", thinking: "high", prompt: { from: "persona", persona: "frontend-developer" },
    promptRev: 0, pane: "w1:p2", sessionFile: "/home/u/.pi/sessions/f.jsonl", state: "active", joinedAt: 1000, modelRecorded: true,
  });
  assert.deepEqual(rec.members[1], {
    key: "backend", name: "Kit", avatar: "kit", role: "Backend developer", access: "write",
    model: "ollama-cloud/x", thinking: "medium", prompt: { from: "persona", persona: "backend-developer" },
    promptRev: 0, pane: "w1:p3", sessionFile: "/home/u/.pi/sessions/b.jsonl", state: "active", joinedAt: 2000, modelRecorded: true,
  });
  assert.equal((rec.members[0] as any).modelRecorded, true);
  assert.deepEqual((f.store.read("shop", "/proj/shop") as any).record, rec, "seeded record persists and parses");
  // lead rules A2: created_session true
  const g = mk();
  const created = g.store.seed(seedInput({ createdSession: true }));
  assert.equal((created as any).record.lead.rules, true, "created_session => rules");
  // A2: lead pi session name <prefix>.lead
  const h = mk();
  const named = h.store.seed(seedInput({ live: live({ panes: live().panes.map((p) => p.name === "lead" ? { ...p, piName: "shop.lead" } : p) }) }));
  assert.equal((named as any).record.lead.rules, true, "named lead => rules");
  // B12 prefix only when a live member pi name confirms it; otherwise session
  const p = mk();
  const confirmed = p.store.seed(seedInput({ state: state({ prefix: "alpha" }), live: live({ panes: live().panes.map((x) => ({ ...x, piName: `alpha.${x.name}` })) }) }));
  assert.equal((confirmed as any).record.prefix, "alpha");
  const q = mk();
  const unconfirmed = q.store.seed(seedInput({ state: state({ prefix: "alpha" }) }));
  assert.equal((unconfirmed as any).record.prefix, "shop", "unconfirmed prefix falls back to the session");
});

test("seed: only live matches; unknown roles B3 read-only own prompt and capitalised first-free avatar; no members found writes nothing", () => {
  const f = mk();
  const st = state({ roles: {
    ...state().roles,
    ops: { pane: "w1:p4", terminal: "term_o", model: "radius/model-x", started: 3000 },
    ghost: { pane: "w1:p9", terminal: "term_g", model: "radius/model-y", started: 4000 }, // no live pane
  } });
  const lv = live({ panes: [
    ...live().panes,
    { pane: "w1:p4", agent: "pi", name: "ops", piName: "shop.ops", matches: true, sessionFile: "/home/u/.pi/sessions/o.jsonl" },
  ] });
  const r = f.store.seed(seedInput({ state: st, live: lv }));
  assert.equal(r.ok, true);
  const rec = (r as any).record as TeamRecord;
  assert.deepEqual(rec.order, ["frontend", "backend", "ops"], "ghost has no live pane and is skipped");
  const ops = rec.members.find((m) => m.key === "ops")!;
  assert.equal(ops.name, "Ops");
  assert.equal(ops.role, "Ops");
  assert.equal(ops.avatar, "coral", "first avatar not used by lead (milo) or matched fixed people (ada, kit)");
  assert.equal(ops.access, "read", "B3 unknown origin is read-only");
  assert.deepEqual(ops.prompt, { from: "own" });
  assert.equal(ops.thinking, "medium");
  assert.equal(ops.model, "radius/model-x");
  assert.equal(ops.modelRecorded, true);
  assert.equal(ops.foreign, true, "B27: an agent not in the catalogue is foreign");
  assert.equal(ops.sessionFile, "/home/u/.pi/sessions/o.jsonl");
  assert.equal("foreign" in rec.members[0]!, false, "known catalogue roles are not foreign");
  // all fixed avatars used? no; ensure first unused tracks used order from lead and fixed people
  assert.equal(new Set(rec.members.map((m) => m.avatar)).size, rec.members.length, "unknown avatar does not collide");
  // B3: a catalogue role without access (old roles --json) is not seedable at all
  const g = mk();
  const noAccess = g.store.seed(seedInput({ catalog: catalog().map((c) => c.key === "backend" ? { key: c.key, persona: c.persona, thinking: c.thinking } : c) }));
  assert.equal(noAccess.ok, true);
  assert.deepEqual((noAccess as any).record.order, ["frontend"], "missing access = not seedable");
  assert.equal((noAccess as any).record.members.some((m: Member) => m.key === "backend"), false);
  // no members found: nothing written, no dirs
  const n = mk();
  const none = n.store.seed(seedInput({ live: live({ panes: [] }) }));
  assert.deepEqual(none, { ok: true, seeded: false });
  assert.deepEqual(n.store.read("shop"), { ok: false, code: "missing" });
  // unmatched pane (matches false / name wrong without matches) -> skipped
  const m = mk();
  const wrong = m.store.seed(seedInput({ state: state({ roles: { frontend: state().roles.frontend! } }), live: live({ panes: [{ pane: "w1:p2", agent: "pi", name: "backend", matches: false }] }) }));
  assert.deepEqual(wrong, { ok: true, seeded: false });
});

test("seed: never replaces an existing record; corrupt and other_project are returned; bad inputs do nothing", () => {
  const f = mk();
  const first = f.store.seed(seedInput()) as any;
  const before = readFileSync(join(f.teams, "shop", "record.json"), "utf8");
  const again = f.store.seed(seedInput({ state: state({ prefix: "other" }) }));
  assert.equal(again.ok, true);
  assert.equal((again as any).seeded, false, "existing record kept");
  assert.equal((again as any).record.rev, 1);
  assert.equal(readFileSync(join(f.teams, "shop", "record.json"), "utf8"), before);
  // other_project
  const other = f.store.seed(seedInput({ dir: "/elsewhere" }));
  assert.equal(other.ok, false);
  assert.equal((other as any).code, "other_project");
  assert.equal(readFileSync(join(f.teams, "shop", "record.json"), "utf8"), before);
  // corrupt
  writeFileSync(join(f.teams, "shop", "record.json"), "{broken");
  const corrupt = f.store.seed(seedInput());
  assert.deepEqual(corrupt, { ok: false, code: "corrupt" });
  assert.equal(readFileSync(join(f.teams, "shop", "record.json"), "utf8"), "{broken");
  // invalid inputs do nothing
  assert.deepEqual(f.store.seed({ ...seedInput(), session: "bad/session" }), { ok: false, code: "bad" });
  assert.deepEqual(f.store.seed({ ...seedInput({ dir: "/a/../b" }) }), { ok: false, code: "bad" });
  assert.deepEqual(f.store.seed({ ...seedInput({ state: state({ leadPane: "p1" }) }) }), { ok: false, code: "bad" });
  assert.equal(first.ok, true);
});

test("P2-5: a record whose session differs from its directory is corrupt and never overwritten", () => {
  const f = mk();
  const made = f.store.write(record());
  assert.equal(made.ok, true);
  const file = join(f.teams, "shop", "record.json");
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  raw.session = "other";
  writeFileSync(file, `${JSON.stringify(raw)}\n`, { mode: 0o600 });
  const before = readFileSync(file, "utf8");
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "corrupt" }, "session mismatch read is corrupt");
  assert.deepEqual(f.store.seed(seedInput()), { ok: false, code: "corrupt" }, "seed refuses it");
  assert.deepEqual(f.store.write(record()), { ok: false, code: "corrupt" }, "write refuses it");
  assert.equal(readFileSync(file, "utf8"), before, "mismatched record bytes kept");
});

test("P1-2: matches is required; held members match name; lead needs matches+pi; leadPane and used panes are skipped", () => {
  // matches missing -> not seeded (even though agent pi and name fit)
  const a = mk();
  const noMatches = a.store.seed(seedInput({
    state: state({ roles: { frontend: state().roles.frontend! } }),
    live: live({ panes: [
      { pane: "w1:p1", agent: "pi", matches: true },
      { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend" } as any,
    ] }),
  }));
  assert.deepEqual(noMatches, { ok: true, seeded: false }, "missing matches is not held");
  assert.deepEqual(a.store.read("shop"), { ok: false, code: "missing" }, "nothing written");

  // two state keys on one pane: only the one whose herdr name fits (order-independent)
  for (const roles of [
    { frontend: state().roles.frontend!, backend: { ...state().roles.backend!, pane: "w1:p2" } },
    { backend: { ...state().roles.backend!, pane: "w1:p2" }, frontend: state().roles.frontend! },
  ]) {
    const b = mk();
    const r = b.store.seed(seedInput({
      state: state({ roles }),
      live: live({ panes: [
        { pane: "w1:p1", agent: "pi", name: "lead", matches: true },
        { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true },
      ] }),
    }));
    assert.equal((r as any).seeded, true);
    assert.deepEqual((r as any).record.order, ["frontend"], "only the matching name on the shared pane");
    assert.equal((r as any).record.members.length, 1);
  }

  // a member state role equal to the lead pane is skipped even if its live fact fits
  const c = mk();
  const leadPane = c.store.seed(seedInput({
    state: state({ roles: { frontend: { ...state().roles.frontend!, pane: "w1:p1" } }, leadPane: "w1:p1" }),
    live: live({ panes: [{ pane: "w1:p1", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true }] }),
  }));
  assert.deepEqual(leadPane, { ok: true, seeded: false }, "lead pane is never a member pane");

  // a second role on a pane already used by an accepted member is skipped
  const d = mk();
  const reused = d.store.seed(seedInput({
    state: state({ roles: { frontend: state().roles.frontend!, backend: state().roles.backend! } }),
    live: live({ panes: [
      { pane: "w1:p1", agent: "pi", name: "lead", matches: true },
      { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true },
      { pane: "w1:p2", agent: "pi", name: "backend", piName: "shop.backend", matches: true },
    ] }),
  }));
  assert.equal((reused as any).seeded, true);
  assert.deepEqual((reused as any).record.order, ["frontend"], "used pane only once");
});

test("P2-3: lead not matched -> seeded:false, retry later; createdSession alone never stores rules", () => {
  const f = mk();
  const r = f.store.seed(seedInput({
    createdSession: true,
    live: live({ panes: [
      { pane: "w1:p1", agent: "pi", name: "lead", matches: false },
      { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true },
      { pane: "w1:p3", agent: "pi", name: "backend", piName: "shop.backend", matches: true },
    ] }),
  }));
  assert.deepEqual(r, { ok: true, seeded: false }, "unmatched lead: no seed");
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "missing" }, "no record written");
  // once the lead matches, the same input seeds and A2 still applies createdSession
  const ok = f.store.seed(seedInput({
    createdSession: true,
    live: live({ panes: live().panes.map((p) => p.name === "lead" ? { ...p, matches: true } : p) }),
  }));
  assert.equal((ok as any).seeded, true);
  assert.equal((ok as any).record.lead.rules, true);
});

test("P2-4: variant and rename in state; original role lookup; other variant or empty catalogue writes nothing", () => {
  // renamed role is looked up by its original catalogue name and is not foreign
  const f = mk();
  const renamed = f.store.seed(seedInput({
    state: state({
      rename: { backend: "server" },
      roles: {
        frontend: state().roles.frontend!,
        server: { ...state().roles.backend!, pane: "w1:p3" },
      },
    }),
    live: live({ panes: [
      { pane: "w1:p1", agent: "pi", name: "lead", matches: true },
      { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true },
      { pane: "w1:p3", agent: "pi", name: "server", piName: "shop.server", matches: true },
    ] }),
  }));
  assert.equal((renamed as any).seeded, true);
  const server = ((renamed as any).record as TeamRecord).members.find((m) => m.key === "server")!;
  assert.equal(server.foreign, undefined, "renamed role is known via its original name");
  assert.deepEqual(server.prompt, { from: "persona", persona: "backend-developer" });
  assert.equal(server.access, "write");
  assert.equal(server.thinking, "medium");
  assert.equal(server.name, "Kit", "fixed person of the original role");
  assert.equal(server.avatar, "kit");

  // empty catalogue: no seeding even with held live roles
  const e = mk();
  const empty = e.store.seed(seedInput({ catalog: [] }));
  assert.deepEqual(empty, { ok: true, seeded: false });
  assert.deepEqual(e.store.read("shop"), { ok: false, code: "missing" }, "empty catalogue writes nothing");

  // the other variant than the catalogue's: full state + small catalogue, small state + full catalogue -> no seed
  const smallCatalog: SeedCatalogRole[] = [
    { key: "explorer", persona: "explorer", thinking: "low", access: "read", model: "ollama-cloud/glm-5.3-flash" },
    { key: "builder", persona: "backend-developer", thinking: "high", access: "write", model: "ollama-cloud/deepseek-v4.1-flash:1214" },
    { key: "tests", persona: "test-engineer", thinking: "medium", access: "write", model: "ollama-cloud/minimax-m3.1-flash" },
    { key: "reviewer", persona: "code-reviewer", thinking: "high", access: "read", model: "claude-bridge/claude-opus-5-6" },
  ];
  const smallState = (): SeedTeamState => state({
    variant: "small",
    roles: {
      explorer: { pane: "w1:p2", terminal: "t1", model: "ollama-cloud/glm-5.3-flash", started: 1000 },
      builder: { pane: "w1:p3", terminal: "t2", model: "ollama-cloud/deepseek-v4.1-flash:1214", started: 2000 },
      tests: { pane: "w1:p4", terminal: "t3", model: "ollama-cloud/minimax-m3.1-flash", started: 3000 },
      reviewer: { pane: "w1:p5", terminal: "t4", model: "claude-bridge/claude-opus-5-6", started: 4000 },
    },
  });
  const smallLive = (): SeedLiveFacts => live({ panes: [
    { pane: "w1:p1", agent: "pi", name: "lead", matches: true },
    { pane: "w1:p2", agent: "pi", name: "explorer", piName: "shop.explorer", matches: true },
    { pane: "w1:p3", agent: "pi", name: "builder", piName: "shop.builder", matches: true },
    { pane: "w1:p4", agent: "pi", name: "tests", piName: "shop.tests", matches: true },
    { pane: "w1:p5", agent: "pi", name: "reviewer", piName: "shop.reviewer", matches: true },
  ] });
  const wrong1 = mk();
  assert.deepEqual(wrong1.store.seed(seedInput({ state: state({ variant: "full" }), catalog: smallCatalog, live: smallLive() })), { ok: true, seeded: false });
  assert.deepEqual(wrong1.store.read("shop"), { ok: false, code: "missing" }, "full state with small catalogue writes nothing");
  const wrong2 = mk();
  assert.deepEqual(wrong2.store.seed(seedInput({ state: smallState(), catalog: catalog(), live: smallLive() })), { ok: true, seeded: false });
  assert.deepEqual(wrong2.store.read("shop"), { ok: false, code: "missing" }, "small state with full catalogue writes nothing");
  // matching small state + small catalogue seeds all four, builder is Kit/Builder (not foreign)
  const good = mk();
  const r = good.store.seed(seedInput({ state: smallState(), catalog: smallCatalog, live: smallLive() }));
  assert.equal((r as any).seeded, true);
  assert.deepEqual((r as any).record.order, ["explorer", "builder", "tests", "reviewer"]);
  const builder = ((r as any).record as TeamRecord).members.find((m) => m.key === "builder")!;
  assert.equal(builder.foreign, undefined);
  assert.equal(builder.name, "Kit");
  assert.equal(builder.role, "Builder");
});

test("P2-6: a session file reported by two panes goes to neither (members or lead)", () => {
  const f = mk();
  const r = f.store.seed(seedInput({
    live: live({ panes: [
      { pane: "w1:p1", agent: "pi", name: "lead", matches: true, sessionFile: "/sessions/shared.jsonl" },
      { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true, sessionFile: "/sessions/f.jsonl" },
      { pane: "w1:p3", agent: "pi", name: "backend", piName: "shop.backend", matches: true, sessionFile: "/sessions/f.jsonl" },
    ] }),
  }));
  assert.equal((r as any).seeded, true);
  const rec = (r as any).record as TeamRecord;
  assert.equal("sessionFile" in rec.members[0]!, false, "frontend shared file dropped");
  assert.equal("sessionFile" in rec.members[1]!, false, "backend shared file dropped");
  assert.equal(rec.lead.sessionFile, "/sessions/shared.jsonl", "unique lead file kept");
  // duplicate between lead and member: neither keeps it
  const g = mk();
  const r2 = g.store.seed(seedInput({
    live: live({ panes: [
      { pane: "w1:p1", agent: "pi", name: "lead", matches: true, sessionFile: "/sessions/shared.jsonl" },
      { pane: "w1:p2", agent: "pi", name: "frontend", piName: "shop.frontend", matches: true, sessionFile: "/sessions/shared.jsonl" },
      { pane: "w1:p3", agent: "pi", name: "backend", piName: "shop.backend", matches: true, sessionFile: "/sessions/b.jsonl" },
    ] }),
  }));
  assert.equal((r2 as any).seeded, true);
  const rec2 = (r2 as any).record as TeamRecord;
  assert.equal("sessionFile" in rec2.lead, false, "lead shared file dropped");
  assert.equal("sessionFile" in rec2.members[0]!, false, "member shared file dropped");
  assert.equal(rec2.members[1]!.sessionFile, "/sessions/b.jsonl", "unique member file kept");
});

test("R1: a catalogue role without a state model uses the catalogue model; skip only when both are missing", () => {
  const f = mk();
  const st = state({ roles: {
    frontend: { pane: "w1:p2", terminal: "term_f", started: 1000 }, // no model in state.json
    backend: { pane: "w1:p3", terminal: "term_b", model: "ollama-cloud/x", started: 2000 },
  } });
  const cat = catalog(); // frontend model claude-bridge/default
  const r = f.store.seed(seedInput({ state: st, catalog: cat }));
  assert.equal((r as any).seeded, true);
  const rec = (r as any).record as TeamRecord;
  const fe = rec.members.find((m) => m.key === "frontend")!;
  assert.equal(fe.model, "claude-bridge/default");
  assert.equal(fe.modelRecorded, true);
  // both state and catalogue model missing -> skipped
  const g = mk();
  const noModel = g.store.seed(seedInput({
    state: state({ roles: { frontend: { pane: "w1:p2", terminal: "term_f", started: 1000 } } }),
    catalog: [{ key: "frontend", persona: "frontend-developer", thinking: "high", access: "write" }],
    live: live({ panes: live().panes.filter((p) => p.name !== "backend") }),
  }));
  assert.deepEqual(noModel, { ok: true, seeded: false }, "catalogue role with neither model is skipped");
});

test("R2: with an ok record of the same dir, seed appends new held roles only (rev + 1) and skips former", () => {
  // first seed: backend pane missing -> only frontend seeded
  const f = mk();
  const first = f.store.seed(seedInput({ live: live({ panes: live().panes.filter((p) => p.name !== "backend") }) }));
  assert.equal((first as any).seeded, true);
  const r1 = (first as any).record as TeamRecord;
  assert.deepEqual(r1.order, ["frontend"]);
  // an edit of the existing member must survive the append
  const edited = parseRecord({ ...r1, rev: r1.rev, members: r1.members.map((m) => m.key === "frontend" ? { ...m, name: "Ada Edited" } : m) })!;
  const w = f.store.write(edited);
  assert.equal(w.ok, true);
  const base = (w as any).record as TeamRecord;
  // backend pane appears; seed again -> backend appended, existing frontend untouched, rev + 1
  const second = f.store.seed(seedInput());
  assert.equal((second as any).seeded, true);
  const r2 = (second as any).record as TeamRecord;
  assert.equal(r2.rev, base.rev + 1);
  assert.deepEqual(r2.order, ["frontend", "backend"]);
  assert.equal(r2.members[0]!.name, "Ada Edited", "existing member untouched");
  assert.deepEqual(r2.members[0], base.members[0], "existing member byte-identical");
  assert.deepEqual(r2.lead, base.lead, "existing lead untouched");
  assert.equal(r2.members[1]!.key, "backend");
  assert.equal(r2.members[1]!.sessionFile, "/home/u/.pi/sessions/b.jsonl");
  // seeding again with nothing new changes nothing (seeded false, no rev bump)
  const third = f.store.seed(seedInput());
  assert.equal((third as any).seeded, false);
  assert.equal((third as any).record.rev, r2.rev);
  // a former key is never appended
  const g = mk();
  const seededWithFormer = g.store.write(record({
    order: ["frontend"],
    members: [member()],
    former: [{ key: "backend", name: "Kit", avatar: "kit", role: "Backend developer", leftAt: 900 }],
  }));
  assert.equal(seededWithFormer.ok, true);
  const noBack = g.store.seed(seedInput());
  assert.equal((noBack as any).seeded, false, "former backend stays out");
  assert.equal(((noBack as any).record as TeamRecord).members.some((m) => m.key === "backend"), false);
});

test("R3: writeText refuses before writing unless the base record dir/rev matches (or missing with rev 0)", () => {
  const f = mk();
  // no record yet: base dir + rev 0 is allowed
  assert.deepEqual(f.store.writeText("shop", "frontend", "# Role\nv1\n", BASE), { ok: true });
  // no record yet with nonzero rev: refused, text kept
  const staleMissing = f.store.writeText("shop", "frontend", "# Role\nv2\n", { dir: "/proj/shop", rev: 1 });
  assert.equal(staleMissing.ok, false);
  assert.equal((staleMissing as any).code, "changed");
  assert.equal(f.store.readText("shop", "frontend").ok && (f.store.readText("shop", "frontend") as any).text, "# Role\nv1\n");
  // create the record at rev 1, then write with matching base works
  const made = f.store.write(record());
  assert.equal(made.ok, true);
  const base1 = (made as any).record as TeamRecord;
  assert.deepEqual(f.store.writeText("shop", "frontend", "# Role\nv3\n", { dir: base1.dir, rev: base1.rev }), { ok: true });
  const file = join(f.teams, "shop", "prompts", "frontend.md");
  const bytes = readFileSync(file, "utf8");
  // stale rev after another write is refused before the file changes
  const stale = f.store.writeText("shop", "frontend", "# Role\nSTALE\n", { dir: base1.dir, rev: base1.rev - 1 });
  assert.equal(stale.ok, false);
  assert.equal((stale as any).code, "changed");
  assert.equal(readFileSync(file, "utf8"), bytes, "stale write left the file bytes unchanged");
  // wrong dir refused
  const wrongDir = f.store.writeText("shop", "frontend", "# Role\nWRONG\n", { dir: "/other/project", rev: base1.rev });
  assert.equal(wrongDir.ok, false);
  assert.equal(readFileSync(file, "utf8"), bytes, "wrong-dir write left the file bytes unchanged");
});

test("refresh: pane/sessionFile change only while holds is true; bad paths refused; stale rev refused; lead and member", () => {
  const f = mk();
  const seeded = (f.store.seed(seedInput()) as any).record as TeamRecord;
  assert.deepEqual(f.store.refresh(seeded, { key: "frontend", holds: false, pane: "w1:p9", sessionFile: "/home/u/.pi/sessions/new.jsonl" }), { ok: true, record: seeded }, "not held: unchanged");
  assert.deepEqual((f.store.read("shop") as any).record.rev, 1, "not held: no write");
  const badPath = f.store.refresh(seeded, { key: "frontend", holds: true, sessionFile: "/a/../b" });
  assert.deepEqual(badPath, { ok: false, code: "bad" });
  const badPane = f.store.refresh(seeded, { key: "frontend", holds: true, pane: "p9" });
  assert.deepEqual(badPane, { ok: false, code: "bad" });
  assert.deepEqual(f.store.refresh(seeded, { key: "ghost", holds: true, pane: "w1:p9" }), { ok: false, code: "bad" });
  assert.deepEqual((f.store.read("shop") as any).record.rev, 1, "bad refresh wrote nothing");
  assert.deepEqual(f.store.refresh(seeded, { key: "frontend", holds: true, sessionFile: "/home/u/.pi/sessions/b.jsonl" }), { ok: false, code: "bad" }, "another member's session file refused");
  assert.deepEqual(f.store.refresh(seeded, { key: "lead", holds: true, sessionFile: "/home/u/.pi/sessions/f.jsonl" }), { ok: false, code: "bad" }, "member session file refused for lead");
  const upd = f.store.refresh(seeded, { key: "frontend", holds: true, pane: "w1:p5", sessionFile: "/home/u/.pi/sessions/f2.jsonl" });
  assert.equal(upd.ok, true);
  const r2 = (upd as any).record as TeamRecord;
  assert.equal(r2.rev, 2);
  assert.equal(r2.members[0]!.pane, "w1:p5");
  assert.equal(r2.members[0]!.sessionFile, "/home/u/.pi/sessions/f2.jsonl");
  assert.equal(r2.members[1]!.sessionFile, "/home/u/.pi/sessions/b.jsonl", "other member untouched");
  const same = f.store.refresh(r2, { key: "frontend", holds: true, pane: "w1:p5", sessionFile: "/home/u/.pi/sessions/f2.jsonl" });
  assert.equal(same.ok, true);
  assert.equal((same as any).record.rev, 2, "no change -> no rev bump/write");
  const lead = f.store.refresh(r2, { key: "lead", holds: true, pane: "w1:p1", sessionFile: "/home/u/.pi/sessions/lead2.jsonl" });
  assert.equal(lead.ok, true);
  const r3 = (lead as any).record as TeamRecord;
  assert.equal(r3.rev, 3);
  assert.equal(r3.lead.sessionFile, "/home/u/.pi/sessions/lead2.jsonl");
  assert.deepEqual(f.store.refresh(seeded, { key: "frontend", holds: true, sessionFile: "/home/u/.pi/sessions/f2.jsonl" }), { ok: false, code: "changed" }, "stale base rev refused");
  assert.equal((f.store.read("shop") as any).record.rev, 3, "stale refresh did not overwrite");
});

test("[lc94-p5a] deleteRecord removes only a valid own-project record and leaves corrupt records alone", () => {
  const f = mk();
  const created = f.store.write(record());
  assert.ok(created.ok);
  assert.deepEqual(f.store.deleteRecord("shop", "/proj/shop"), { ok: true });
  assert.deepEqual(f.store.read("shop"), { ok: false, code: "missing" });
  assert.deepEqual(f.store.deleteRecord("shop", "/proj/shop"), { ok: true }, "idempotent");
  const c2 = f.store.write(record());
  assert.ok(c2.ok);
  assert.deepEqual(f.store.deleteRecord("shop", "/other/proj"), { ok: false, code: "other_project" });
  assert.equal(f.store.read("shop").ok, true, "wrong project keeps the record");
  const file = join(f.teams, "shop", "record.json");
  writeFileSync(file, "{not json", { mode: 0o600 }); chmodSync(file, 0o600);
  assert.deepEqual(f.store.deleteRecord("shop", "/proj/shop"), { ok: false, code: "corrupt" });
  assert.equal(readFileSync(file, "utf8"), "{not json", "corrupt record is never removed");
  assert.deepEqual(f.store.deleteRecord("../x", "/proj/shop"), { ok: false, code: "bad" });
});

test("[lc94-r5fixb] isPiSessionFile: only inside pi sessions root, .jsonl, no .. (lexical)", async () => {
  const { isPiSessionFile } = await import("./memberstore.ts");
  const home = "/home/u";
  assert.equal(isPiSessionFile(home, "/home/u/.pi/agent/sessions/lead.jsonl"), true);
  assert.equal(isPiSessionFile(home, "/home/u/.pi/agent/sessions/sub/web.jsonl"), true);
  assert.equal(isPiSessionFile("/home/u/", "/home/u/.pi/agent/sessions/lead.jsonl"), true);
  for (const bad of [
    "/home/u/.pi/agent/sessions/../etc/lead.jsonl",
    "/home/u/.pi/agent/sessions/a..b.jsonl",
    "/home/u/.pi/agent/sessions/lead.txt",
    "/home/u/.pi/agent/sessions/lead.jsonl/",
    "/home/u/.pi/agent/sessions/",
    "/home/u/.pi/agent/sessionsX/lead.jsonl",
    "/tmp/x.jsonl",
    "relative/lead.jsonl",
    "/home/u/.pi/agent/sessions/lead.jsonl\0",
  ]) assert.equal(isPiSessionFile(home, bad), false, bad);
  assert.equal(isPiSessionFile(undefined, "/home/u/.pi/agent/sessions/lead.jsonl"), false);
});

test("[lc94-r5fixb] moveSessionDirAside moves a real private dir aside, never a symlink or untrusted root", async () => {
  const { moveSessionDirAside } = await import("./memberstore.ts");
  const f = mk();
  assert.deepEqual(moveSessionDirAside({ dir: f.teams, session: "shop", uid: UID, now: () => NOW }), { ok: true, moved: false }, "root missing");
  mkdirSync(f.teams, { recursive: true, mode: 0o700 }); chmodSync(f.teams, 0o700);
  assert.deepEqual(moveSessionDirAside({ dir: f.teams, session: "shop", uid: UID, now: () => NOW }), { ok: true, moved: false }, "session missing");
  mkdirSync(join(f.teams, "shop"), { mode: 0o700 }); chmodSync(join(f.teams, "shop"), 0o700);
  writeFileSync(join(f.teams, "shop", "record.json"), "old", { mode: 0o600 });
  assert.deepEqual(moveSessionDirAside({ dir: f.teams, session: "shop", uid: UID, now: () => NOW }), { ok: true, moved: true });
  const aside = join(f.teams, `shop.old-${NOW}`);
  assert.equal(readFileSync(join(aside, "record.json"), "utf8"), "old");
  assert.throws(() => lstatSync(join(f.teams, "shop")), /ENOENT/, "old name gone");
  // second time same now collision gets suffix
  mkdirSync(join(f.teams, "shop"), { mode: 0o700 }); chmodSync(join(f.teams, "shop"), 0o700);
  assert.deepEqual(moveSessionDirAside({ dir: f.teams, session: "shop", uid: UID, now: () => NOW }), { ok: true, moved: true });
  assert.equal(lstatSync(join(f.teams, `shop.old-${NOW}-1`)).isDirectory(), true);
  // symlink is never followed or moved
  const outside = join(f.root, "outside"); mkdirSync(outside, { mode: 0o700 }); chmodSync(outside, 0o700);
  symlinkSync(outside, join(f.teams, "link"));
  assert.deepEqual(moveSessionDirAside({ dir: f.teams, session: "link", uid: UID, now: () => NOW }), { ok: true, moved: false });
  assert.equal(lstatSync(outside).isDirectory(), true);
  // foreign uid / bad root untouched
  assert.deepEqual(moveSessionDirAside({ dir: f.teams, session: "shop", uid: UID + 1, now: () => NOW }), { ok: true, moved: false });
});
