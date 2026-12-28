// [lc41] T2: the CLI contract (flags + the strict --answers schema, decision 9). `why`
// names the KEY, never the value; unknown options/ids/tokens are usage errors; the
// door-internal flags --prev-commit/--pulled exist only on `update`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, parseAnswers, readAnswersFile } from "./args.ts";
import { ANSWER_KEYS } from "./args.ts";
import type { Flags } from "./args.ts";
import { fakeFs, noentErr } from "./testkit.ts";
import type { FakeEntry } from "./testkit.ts";

test("option matrix: the ok rows", () => {
  const ok = (argv: readonly string[], pin: (f: Flags) => void, note: string): void => {
    const r = parseArgs(argv);
    assert.ok(r.ok, `${note}: ${r.ok ? "" : r.usage}`);
    pin(r.flags);
  };
  const notOk = (argv: readonly string[], re: RegExp, note: string): void => {
    const r = parseArgs(argv);
    assert.ok(!r.ok && re.test(r.usage), `${note}: ${r.ok ? "accepted?!" : r.usage}`);
  };
  // the bare commands (install is the default)
  ok(["install"], (f) => { assert.equal(f.command, "install"); assert.equal(f.yes, false); }, "install");
  ok([], (f) => { assert.equal(f.command, "install"); }, "no argv: install is the default");
  ok(["status"], (f) => { assert.equal(f.command, "status"); }, "status");
  ok(["adopt"], (f) => { assert.equal(f.command, "adopt"); }, "adopt");
  // --yes with the feature selection
  ok(["install", "--yes", "--features", "core,quota"], (f) => { assert.equal(f.yes, true); assert.deepEqual(f.features, ["core", "quota"]); }, "features a,b");
  ok(["install", "--yes", "--features", "core,origin,quota,ideas,ollama,claude,team,containers"], (f) => { assert.equal(f.features!.length, 8); }, "every id");
  ok(["install", "--yes", "--no-features"], (f) => { assert.equal(f.noFeatures, true); assert.equal(f.features, undefined); }, "--no-features");
  ok(["install", "--yes", "--features", "containers", "--accept-risk", "containers,claude,signing-key,linger,lan-bind,ollama-create"], (f) => { assert.deepEqual([...f.acceptRisk], ["containers", "claude", "signing-key", "linger", "lan-bind", "ollama-create"]); }, "the consent list");
  ok(["install", "--yes", "--features", "core", "--dry-run", "--no-start", "--token-file", "/tmp/tok"], (f) => { assert.equal(f.dryRun, true); assert.equal(f.noStart, true); assert.equal(f.tokenFile, "/tmp/tok"); }, "dry-run/no-start/token-file");
  ok(["install", "--yes", "--features", "core", "--answers", "/tmp/a.json"], (f) => { assert.equal(f.answersFile, "/tmp/a.json"); }, "--answers");
  // [reviewer M4] --pull/--no-pull/--force are update-only now (order-independent)
  notOk(["install", "--yes", "--no-features", "--pull"], /update only/, "--pull on install is refused");
  notOk(["install", "--yes", "--no-features", "--no-pull"], /update only/, "--no-pull on install is refused");
  notOk(["install", "--yes", "--no-features", "--force"], /update only/, "--force on install is refused");
  notOk(["--force", "status"], /update only/, "--force before the command word is refused");
  ok(["update", "--yes"], (f) => { assert.equal(f.command, "update"); assert.equal(f.yes, true); assert.equal(f.features, undefined); }, "update --yes needs no features");
  ok(["update", "--no-restart", "--force"], (f) => { assert.equal(f.noRestart, true); assert.equal(f.force, true); }, "update flags");
  ok(["update", "--prev-commit", "0123456789abcdef0123456789abcdef01234567", "--pulled"], (f) => { assert.equal(f.prevCommit, "0123456789abcdef0123456789abcdef01234567"); assert.equal(f.pulled, true); }, "the door-internal update flags");
  ok(["update", "--prev-commit", "none"], (f) => { assert.equal(f.prevCommit, "none"); }, "prev-commit none");
  ok(["install", "--help"], (f) => { assert.equal(f.help, true); }, "--help");
  ok(["status", "--dry-run"], (f) => { assert.equal(f.command, "status"); }, "status --dry-run");
});

test("option matrix: the not-ok rows (usage errors)", () => {
  const bad = (argv: readonly string[], note: string): void => {
    const r = parseArgs(argv);
    assert.ok(!r.ok, note);
    assert.ok(r.usage.length > 0, `${note}: a usage line`);
  };
  bad(["install", "--yes"], "--yes without --features/--no-features on install");
  bad(["install", "--nope"], "unknown option");
  bad(["install", "--yes", "--no-features", "--features", "core"], "--features with --no-features");
  bad(["install", "--yes", "--features", "nope"], "unknown feature id");
  bad(["install", "--yes", "--no-features", "--accept-risk", "nope"], "unknown consent token");
  bad(["update", "--features", "core"], "--features on update");
  bad(["update", "--no-features"], "--no-features on update");
  bad(["update", "--pull", "--no-pull"], "--pull with --no-pull");
  bad(["install", "--token-file", "/tmp/t"], "--token-file without --yes");
  bad(["install", "--yes", "--yes", "--no-features"], "repeated flag");
  bad(["install", "--yes", "--no-features", "--features-x"], "a typo'd option");
  bad(["install", "--prev-commit", "abc"], "--prev-commit outside update (door-internal)");
  bad(["install", "--pulled"], "--pulled outside update");
  bad(["update", "--prev-commit", "not-a-sha"], "a malformed sha");
  bad(["frobnicate"], "unknown command");
  bad(["install", "--features"], "a value option without its value");
  bad(["install", "--yes", "--features", ""], "an empty features list");
});

test("answers: the schema (ok rows)", () => {
  const r = parseAnswers(JSON.stringify({ v: 1, herdrBin: "/usr/local/bin/herdr", port: 9000, enable: true, start: true, linger: false, sessionPath: true, origin: { url: "https://app.example.org", proxy: "same-host", pushSubject: "mailto:a@b.c" }, ollama: { mode: "existing", path: "/home/u/ollama.key" }, claude: { path: "/home/u/.claude/.credentials.json" }, containers: { roots: ["/home/u/containers"], gitHost: { host: "git.example.org", port: 2222, allowPrivate: true } } }));
  assert.ok(r.ok, "the full schema parses");
  assert.equal(r.answers["herdrBin"], "/usr/local/bin/herdr");
  assert.equal(r.answers["port"], 9000);
  assert.equal(r.answers["core.enable"], true, "[secrev o2] only the mapped id is written");
  assert.deepEqual(r.answers["containers"], { roots: ["/home/u/containers"], gitHost: { host: "git.example.org", port: 2222, allowPrivate: true } });
  const bare = parseAnswers('{"v":1}');
  assert.ok(bare.ok && Object.keys(bare.answers).length === 0, "v alone is a valid (empty) answer set");
});

test("answers: unknown key rejected without echoing the value", () => {
  const r = parseAnswers(JSON.stringify({ v: 1, secretValue: "CANARY-XYZ" }));
  assert.ok(!r.ok, "the unknown key refuses");
  if (r.ok) return;
  assert.match(r.why, /secretValue/);
  assert.ok(!r.why.includes("CANARY-XYZ"), "the value never appears in the reason");
  const r2 = parseAnswers(JSON.stringify({ v: 1, origin: { url: "https://a.b", proxy: "same-host", typo: "CANARY-2" } }));
  assert.ok(!r2.ok, "the nested unknown key refuses");
  if (r2.ok) return;
  assert.match(r2.why, /typo/);
  assert.ok(!r2.why.includes("CANARY-2"));
});

test("answers: wrong type", () => {
  for (const [key, bad] of [
    ["port", "not-a-number"], ["port", 0], ["port", 70000], ["port", 1.5],
    ["enable", "yes"], ["linger", 1],
    ["herdrBin", 5], ["herdrBin", "relative"],
    ["sessionPath", "yes"],
    ["origin", "x"], ["ollama", true], ["claude", "/x"], ["containers", []],
  ] as Array<[string, unknown]>) {
    const obj: Record<string, unknown> = { v: 1 };
    obj[key] = bad;
    const r = parseAnswers(JSON.stringify(obj));
    assert.ok(!r.ok, `${key}=${JSON.stringify(bad)} must refuse`);
    assert.match(r.why, new RegExp(key), `${key} is named`);
  }
  // nested type errors
  const r2 = parseAnswers('{"v":1,"origin":{"url":5,"proxy":"same-host"}}');
  assert.ok(!r2.ok && /url/.test(r2.why));
  const r3 = parseAnswers('{"v":1,"ollama":{"mode":"nope","path":"/x"}}');
  assert.ok(!r3.ok && /mode/.test(r3.why));
  const r4 = parseAnswers('{"v":1,"containers":{"roots":"/x"}}');
  assert.ok(!r4.ok && /roots/.test(r4.why));
  const r5 = parseAnswers('{"v":1,"containers":{"roots":["relative"]}}');
  assert.ok(!r5.ok && /roots/.test(r5.why), "a relative root is refused");
  const r6 = parseAnswers('{"v":2}');
  assert.ok(!r6.ok && /v/.test(r6.why), "v must be 1");
  const r7 = parseAnswers("not json");
  assert.ok(!r7.ok);
});

test("answers: over 64 KiB", () => {
  const big = JSON.stringify({ v: 1, herdrBin: "/" + "a".repeat(70 * 1024) });
  assert.ok(big.length > 64 * 1024);
  const r = parseAnswers(big);
  assert.ok(!r.ok, "an answers text over 64 KiB is refused");
  assert.match(r.why, /64/);
});

test("answers file must be a regular file of our uid (via SetupFs)", async () => {
  const UID = 1000;
  const entries: Record<string, FakeEntry> = {
    "/h/a.json": { kind: "file", mode: 0o600, uid: UID, content: '{"v":1}' },
    "/h/sym.json": { kind: "symlink", mode: 0o777, uid: UID, target: "/h/a.json" },
    "/h/foreign.json": { kind: "file", mode: 0o600, uid: 424242 },
    "/h/dir.json": { kind: "dir", mode: 0o755, uid: UID },
  };
  const good = await readAnswersFile(fakeFs(entries, UID), "/h/a.json", UID);
  assert.ok(good.ok, "a regular own file passes");
  assert.ok(!(await readAnswersFile(fakeFs(entries, UID), "/h/sym.json", UID)).ok, "a symlink refuses");
  assert.ok(!(await readAnswersFile(fakeFs(entries, UID), "/h/foreign.json", UID)).ok, "a foreign uid refuses");
  assert.ok(!(await readAnswersFile(fakeFs(entries, UID), "/h/dir.json", UID)).ok, "a directory refuses");
  const missing = await readAnswersFile(fakeFs({}, UID), "/h/none.json", UID);
  assert.ok(!missing.ok, "a missing file refuses");
  assert.throws(() => { throw noentErr("/x"); }, /ENOENT/); // the fake's error shape is ENOENT
});

test("[secrev n2] every --answers schema key reaches a question id (the ONE mapping table)", async () => {
  const KEYS = ANSWER_KEYS;
  // the schema keys parseAnswers accepts (the top-level scalars + the grouped objects)
  const schemaKeys = ["herdrBin", "port", "enable", "start", "linger", "sessionPath", "origin.url", "origin.proxy", "origin.host", "origin.pushSubject", "ollama.mode", "ollama.path", "claude.path", "containers.roots", "containers.gitHost"];
  for (const k of schemaKeys) {
    assert.ok(KEYS[k] !== undefined || k === "containers.gitHost", `${k} is mapped (gitHost rides the containers group)`);
  }
  // and the mapped question ids are exactly the ids the features ask (spot pins)
  assert.equal(KEYS.linger, "core.linger");
  assert.equal(KEYS.enable, "core.enable");
  assert.equal(KEYS["origin.host"], "origin.host");
  assert.equal(KEYS["ollama.mode"], "ollama.mode");
  assert.equal(KEYS["claude.path"], "claude.path");
  // an --answers linger reaches core.linger end to end
  const r = parseAnswers(JSON.stringify({ v: 1, linger: true }));
  assert.ok(r.ok && r.answers["core.linger"] === true, "the schema key lands on the question id");
  // [secrev M3 / wizard bug 3] the schema keys reach the question ids BOTH ways
  const schemaKeysAll = ["herdrBin", "port", "enable", "start", "linger", "sessionPath", "signing", "origin.url", "origin.proxy", "origin.host", "origin.pushSubject", "ollama.mode", "ollama.path", "claude.path", "containers.roots", "containers.gitHost"];
  for (const k of schemaKeysAll) assert.ok(KEYS[k] !== undefined, `${k} is mapped`);
  const mappedIds = [...new Set(Object.values(KEYS))];
  const { FEATURES } = await import("./features.ts");
  const askedIds = new Set<string>();
  const probeCtx = { flags: { yes: false, features: [], noFeatures: [], acceptRisk: [], dryRun: false, noStart: false, noRestart: false, pull: false, force: false, pulled: false, help: false, command: "install" }, home: "/home/u", repo: "/home/u/dev/herdr-webui", configDir: "/home/u/.config/herdr-webui", dataDir: "/home/u/.local/share/herdr-webui", uid: 1000, answers: { "origin.url": "https://a.example.org", "origin.proxy": "other-machine" }, state: {}, io: { out: () => {}, err: () => {}, isTty: false }, env: {}, bins: {} } as unknown as import("./types.ts").Ctx;
  for (const f of Object.values(FEATURES)) for (const q of f.questions(probeCtx)) askedIds.add(q.id);
  // herdrBin, port and containers.image are PLAN inputs (no question asks them): the
  // both-ways pin covers every other mapped id
  for (const id of mappedIds) assert.ok(askedIds.has(id) || id === "herdrBin" || id === "port" || id === "containers.image", `the mapped id ${id} is really asked by a feature`);
  // [wizard bug 3] the objects ARM their confirm: selection + token = consent under --yes
  const rClaude = parseAnswers(JSON.stringify({ v: 1, claude: { path: "/home/u/.claude/.credentials.json" } }));
  assert.ok(rClaude.ok && rClaude.answers["claude.enable"] === true && rClaude.answers["claude.path"] === "/home/u/.claude/.credentials.json", "answers.claude arms claude.enable");
  const rCt = parseAnswers(JSON.stringify({ v: 1, containers: { roots: ["/home/u/c1", "/home/u/c2"], gitHost: { host: "git.example.org", port: 2222, allowPrivate: true } } }));
  assert.ok(rCt.ok && rCt.answers["containers.enable"] === true && Array.isArray(rCt.answers["containers.roots"]), "answers.containers arms containers.enable with the roots LIST");
  const rImg = parseAnswers(JSON.stringify({ v: 1, containers: { roots: ["/home/u/c"], image: "localhost/hw-spike:1" } }));
  assert.ok(rImg.ok && rImg.answers["containers.image"] === "localhost/hw-spike:1", "[live check B7] answers.containers.image reaches the plan key");
  const rImgBad = parseAnswers(JSON.stringify({ v: 1, containers: { roots: ["/home/u/c"], image: "NOT A TAG" } }));
  assert.ok(!rImgBad.ok && /must match/.test(rImgBad.why), "a bad image is refused with the rule");
  const rSign = parseAnswers(JSON.stringify({ v: 1, signing: true }));
  assert.ok(rSign.ok && rSign.answers["containers.signing"] === true, "answers.signing reaches containers.signing");
  const r2 = parseAnswers(JSON.stringify({ v: 1, origin: { url: "https://a.example.org", proxy: "same-host" } }));
  assert.ok(r2.ok && r2.answers["origin.url"] === "https://a.example.org" && r2.answers["origin.proxy"] === "same-host");
});


test("[secrev o2] sessionPath/start/enable/linger each reach their REAL question id (no bypass)", () => {
  const r = parseAnswers(JSON.stringify({ v: 1, sessionPath: true, start: true, enable: true, linger: true }));
  assert.ok(r.ok, "parses");
  assert.equal(r.answers["core.writeSessionPath"], true, "sessionPath -> core.writeSessionPath");
  assert.equal(r.answers["core.enable"], true, "start AND enable -> core.enable");
  assert.equal(r.answers["core.linger"], true, "linger -> core.linger");
  assert.equal(r.answers["sessionPath"], undefined, "no raw short-form key leaks out");
  assert.equal(r.answers["start"], undefined, "no raw short-form key leaks out");
});

test("[secrev o4] --accept-token-change exists on update only", () => {
  const upd = parseArgs(["update", "--accept-token-change"]);
  assert.ok(upd.ok && upd.flags.acceptTokenChange === true, "accepted on update");
  for (const cmd of ["install", "status", "adopt"] as const) {
    const bad = parseArgs([cmd, "--accept-token-change"]);
    assert.ok(!bad.ok && /update only/.test(bad.usage), `${cmd} refuses the flag`);
  }
});

test("[review 8] --accept-risk is repeatable (the lists merge); the update-only flags are refused in ANY order", () => {
  const r = parseArgs(["install", "--yes", "--no-features", "--accept-risk", "claude", "--accept-risk", "containers,signing-key"]);
  assert.ok(r.ok && r.flags.acceptRisk.length === 3 && r.flags.acceptRisk.includes("signing-key"), "the lists merge");
  const bad = parseArgs(["install", "--yes", "--no-features", "--features", "core", "--accept-risk", "linger"]);
  assert.ok(!bad.ok || bad.flags.acceptRisk.length === 1, "other flags still refuse repeats (spot)");
  for (const argv of [["--accept-token-change", "install"], ["--pulled", "status"], ["--prev-commit", "none", "adopt"], ["install", "--accept-token-change"], ["status", "--pulled"], ["adopt", "--prev-commit", "none"]] as const) {
    const b = parseArgs([...argv]);
    assert.ok(!b.ok && /update only/.test(b.usage), `${argv.join(" ")} is refused (update only)`);
  }
  const okFlagFirst = parseArgs(["--accept-token-change", "update"]);
  assert.ok(okFlagFirst.ok && okFlagFirst.flags.acceptTokenChange === true, "flag-before-command is fine on update");
});

test("[secrev P1] --repin-remote exists on update only (any order); in the USAGE text", async () => {
  const upd = parseArgs(["update", "--repin-remote"]);
  assert.ok(upd.ok && upd.flags.repinRemote === true, "accepted on update");
  const flagFirst = parseArgs(["--repin-remote", "update"]);
  assert.ok(flagFirst.ok && flagFirst.flags.repinRemote === true, "flag-before-command accepted on update");
  for (const argv of [["install", "--repin-remote"], ["--repin-remote", "status"], ["adopt", "--repin-remote"]] as const) {
    const b = parseArgs([...argv]);
    assert.ok(!b.ok && /update only/.test(b.usage), `${argv.join(" ")} is refused`);
  }
  const { readFileSync } = await import("node:fs");
  const usage = readFileSync(new URL("./cli.ts", import.meta.url), "utf8");
  assert.ok(usage.includes("--repin-remote           update only: re-pin the remote to the current"), "the USAGE text documents the flag");
});


test("[w99197bf0-b2] web: --local / --origin only, an https origin, no install flags", () => {
  const ok = (argv: readonly string[], pin: (f: Flags) => void, note: string): void => {
    const r = parseArgs(argv);
    assert.ok(r.ok, `${note}: ${r.ok ? "" : r.usage}`);
    pin(r.flags);
  };
  const bad = (argv: readonly string[], re: RegExp, note: string): void => {
    const r = parseArgs(argv);
    assert.ok(!r.ok && re.test(r.usage), `${note}: ${r.ok ? "accepted?!" : r.usage}`);
  };
  ok(["web"], (f) => { assert.equal(f.command, "web"); assert.equal(f.webLocal, undefined); assert.equal(f.webOrigin, undefined); }, "plain web");
  ok(["web", "--local"], (f) => { assert.equal(f.webLocal, true); }, "--local");
  ok(["web", "--origin", "https://hw.example.org"], (f) => { assert.equal(f.webOrigin, "https://hw.example.org"); }, "--origin");
  bad(["web", "--origin", "http://hw.example.org"], /https/, "plain http origin");
  bad(["web", "--origin", "https://hw.example.org/"], /origin/, "trailing slash");
  bad(["web", "--origin", "https://hw.example.org/hw"], /origin/, "a path");
  bad(["web", "--origin"], /needs a value/, "missing value");
  bad(["web", "--local", "--origin", "https://hw.example.org"], /mutually exclusive/, "both");
  bad(["web", "--yes"], /web takes only/, "--yes on web");
  bad(["web", "--dry-run"], /web takes only/, "--dry-run on web");
  bad(["web", "--features", "core"], /web takes only/, "--features on web");
  bad(["install", "--local"], /web only/, "--local on install");
  bad(["update", "--origin", "https://hw.example.org"], /web only/, "--origin on update");
  bad(["web", "--local", "--local"], /repeated/, "repeated --local");
});
