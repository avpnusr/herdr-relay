import { test } from "node:test";
import assert from "node:assert/strict";
import type { PaneNode, SessionTree } from "../../src/shared/protocol.ts";
import { isCwd } from "../../src/shared/protocol.ts";
import { codeText, confirmPath, requestErrorText, dirProblem, formProblems, nameProblem, phase, stepText, suggestDirs, suggestName, teamRefusalText } from "./lifecycle.ts";
import { TEAM_WHY } from "../../src/shared/team.ts";
import { isSessionName } from "../../src/server/ids.ts";

test("nameProblem rejects empty, dots, slashes and existing names", () => {
  assert.equal(nameProblem("work", ["other"]), undefined);
  for (const bad of ["", "..", "a..b", ".hidden", "a/b", "-x", "a b", "x".repeat(65)]) assert.notEqual(nameProblem(bad, []), undefined, JSON.stringify(bad));
  assert.match(nameProblem("work", ["work"]) ?? "", /already exists/);
});

test("dirProblem rejects relative, NUL and over 4096 bytes", () => {
  assert.equal(dirProblem("/home/u/proj"), undefined);
  assert.notEqual(dirProblem("proj"), undefined);
  assert.notEqual(dirProblem(""), undefined);
  assert.notEqual(dirProblem("/a\u0000b"), undefined);
  assert.notEqual(dirProblem("/a\nb"), undefined);
  assert.equal(dirProblem("/" + "a".repeat(4095)), undefined);
  assert.notEqual(dirProblem("/" + "a".repeat(4096)), undefined);
  assert.notEqual(dirProblem("/" + "é".repeat(2048)), undefined); // bytes, not characters
});

const pane = (id: string, cwd: string): PaneNode => ({ paneId: id, tabId: "w1:t1", workspaceId: "w1", cwd, title: "" });
const tree = (name: string, cwds: string[]): SessionTree => ({ name, instance: "i", workspaces: [], panes: Object.fromEntries(cwds.map((c, i) => [`w1:p${i + 1}`, pane(`w1:p${i + 1}`, c)])) });

test("suggestDirs orders most-used first and sanitizes bidi controls", () => {
  const m = new Map([
    ["a", tree("a", ["/b", "/a", "/b", "/evil‮gpj.txt", "relative", ""])],
    ["b", tree("b", ["/b", "/a"])],
  ]);
  assert.deepEqual(suggestDirs(m), ["/b", "/a", "/evilgpj.txt"]);
  const many = new Map([["a", tree("a", Array.from({ length: 12 }, (_, i) => `/d${String(i).padStart(2, "0")}`))]]);
  assert.equal(suggestDirs(many).length, 8);
});

test("suggestName from /home/u/my proj gives a valid name not in existing", () => {
  assert.equal(suggestName("/home/u/my proj", []), "my-proj");
  assert.equal(suggestName("/home/u/my proj", ["my-proj"]), "my-proj-2");
  assert.equal(suggestName("/", []), "session");
  assert.equal(suggestName("/x/.config", []), "config");
  for (const d of ["/a/b..c", "/ü/ö", "/" + "x".repeat(200), "/-"]) assert.ok(isSessionName(suggestName(d, [])), d);
});

test("a failed progress with path asks for confirmation and resends the resolved path", () => {
  assert.equal(confirmPath({ step: "failed", code: "bad_request", path: "/real/dir" }, "/link"), "/real/dir");
  assert.equal(confirmPath({ step: "failed", code: "bad_request", path: "/same" }, "/same"), undefined); // already confirmed once: no loop
  assert.equal(confirmPath({ step: "failed", code: "bad_request" }, "/x"), undefined);
  assert.equal(confirmPath({ step: "failed", code: "exists", path: "/real" }, "/x"), undefined);
  assert.equal(confirmPath({ step: "workspace", path: "/real" }, "/x"), undefined);
  assert.equal(confirmPath(undefined, "/x"), undefined);
});

test("the new dialog pre-validates name and directory with the shared validators", () => {
  assert.deepEqual(formProblems("ok", "/tmp", []), {});
  assert.notEqual(formProblems("a/b", "/tmp", []).name, undefined);
  assert.notEqual(formProblems("ok", "tmp", []).dir, undefined);
  assert.notEqual(formProblems("taken", "/tmp", ["taken"]).name, undefined);
  const both = formProblems("", "", []);
  assert.ok(both.name !== undefined && both.dir !== undefined);
});

test("phase: form until submitted, then running / failed / done / lost", () => {
  assert.equal(phase(false, undefined, false, true), "form");
  assert.equal(phase(true, { step: "agent" }, false, true), "running");
  assert.equal(phase(true, { step: "failed", code: "busy" }, false, true), "failed");
  assert.equal(phase(true, undefined, true, true), "done"); // done clears the entry, `finished` names the session
  assert.equal(phase(true, undefined, false, true), "lost");
  assert.equal(phase(true, { step: "server" }, false, false), "lost"); // socket dropped
});

test("dirProblem agrees with the parser's isCwd on every input (one shared validator)", () => {
  const samples = ["/", "/home/u", "", "rel", "/a\u0000b", "/a\nb", "/a\u007fb", "/a\u0085b", "/a\u202eb", "/a\u2066b", "/" + "a".repeat(4095), "/" + "a".repeat(4096), "/" + "é".repeat(2048), "/ü/ö", "/a b/ c"];
  for (const d of samples) assert.equal(dirProblem(d) === undefined, isCwd(d), JSON.stringify(d.slice(0, 20)));
});

test("every refusal code has its own clear message", () => {
  const codes = ["busy", "forbidden", "not_found", "exists", "limit", "agent_unavailable", "timeout", "bad_request", "failed", "blocked", "unconfirmed"];
  const texts = codes.map((c) => codeText(c));
  assert.equal(new Set(texts).size, codes.length, "one distinct message per code");
  for (const t of texts) assert.ok(t.length > 20 && !/herdr|systemd|\bcode\b/i.test(t), t); // plain words, never backend text
  assert.match(codeText("busy"), /another/i);
  assert.match(codeText("exists"), /already exists/i);
  assert.match(codeText("forbidden"), /not allowed/i);
  assert.match(codeText("not_found"), /not found/i);
  assert.match(codeText("limit"), /limit|too many/i);
  assert.match(codeText("blocked"), /blocked/i);
  assert.match(codeText("unconfirmed"), /not confirmed/i);
  assert.equal(codeText(undefined), codeText("failed")); // no code: the generic message
});

test("agent_unavailable says the new session was removed (the server cleans up); exists also names a server that could not start", () => {
  assert.equal(codeText("agent_unavailable"), "pi did not start; the new session was removed.");
  assert.match(codeText("exists"), /already exists/i);
  assert.match(codeText("exists"), /server could not start/i);
  assert.match(codeText("exists"), /journal/i);
});

test("page-level request errors name what failed: a stop refusal says so, a tree refusal is not a lifecycle error", () => {
  assert.match(requestErrorText("limit", "stop:work"), /stop.*work.*limit/i);
  assert.match(requestErrorText("busy", "stop:a\u202eb"), /stop/i);
  assert.equal(requestErrorText("busy", "stop:a\u202eb").includes("\u202e"), false); // the name is sanitized text
  assert.match(requestErrorText("limit", "tree:work"), /work/);
  assert.equal(requestErrorText("failed", undefined), "Request failed (failed).");
  assert.equal(requestErrorText("failed", "7"), "Request failed (failed).");
});

test("requestErrorText: blocked and unconfirmed read as sentences, never as a raw code", () => {
  assert.equal(requestErrorText("blocked", undefined), codeText("blocked"));
  assert.equal(requestErrorText("unconfirmed", "prompt:s/w1:p1"), codeText("unconfirmed"));
  assert.match(requestErrorText("limit", undefined), /limit/);
});

test("formProblems with a team: a name of 41 chars is fine, 42 is refused; a path with a space is refused; without a team nothing changes", () => {
  const n41 = "a".repeat(41);
  const n42 = "a".repeat(42);
  assert.deepEqual(formProblems(n41, "/tmp/x", [], true), {});
  assert.equal(formProblems(n42, "/tmp/x", [], true).name, "With a team the session name can have at most 41 characters.");
  assert.equal(formProblems("ok", "/tmp/my dir", [], true).dir, "With a team the path may only contain letters, digits and . _ / @ + : = , -");
  assert.deepEqual(formProblems(n42, "/tmp/my dir", [], false), formProblems(n42, "/tmp/my dir", []), "Solo is unchanged");
  assert.deepEqual(formProblems("ok", "/tmp/my dir", []), {}, "a path with a space is fine for Solo");
  assert.deepEqual(formProblems("ok", "/tmp/a-b_c.d@e+f:g=h,i", [], true), {}, "the whole team alphabet passes");
  assert.equal(formProblems("ok", "rel", [], true).dir, "Enter an absolute path (starting with /).", "the generic problem comes first");
});

test("stepText knows the team step; phase with the team step is `running`", () => {
  assert.equal(stepText("team"), "starting the team");
  assert.equal(phase(true, { step: "team" }, false, true), "running");
  assert.equal(phase(true, { step: "team" }, false, false), "lost");
});

test("teamRefusalText: one fixed English text per why, all non-empty and distinct; none without a why", () => {
  const all = TEAM_WHY; // the shared list: a new token without a text fails here
  const texts = all.map((w) => teamRefusalText(w));
  for (const t of texts) assert.ok(typeof t === "string" && t.length > 15, String(t));
  assert.equal(new Set(texts).size, all.length);
  assert.equal(teamRefusalText(undefined), undefined);
  assert.equal(teamRefusalText("rate"), "At most 3 teams per hour. Try again later.");
  assert.equal(teamRefusalText("cap"), "Too many agents are running already (at most 30 including the new team).");
  assert.equal(teamRefusalText("state_exists"), "This folder has the team of another session that still exists (.herdr-team/state.json). Delete that session, or use another folder. If there is no such session, remove that file in a terminal.");
  assert.equal(teamRefusalText("bogus" as never), undefined);
  assert.equal(typeof teamRefusalText("model"), "string", "[lc51] model has a text");
  assert.ok((teamRefusalText("model") as string).length > 15, "[lc51] the model text is a real sentence");
});

test("the `full` code has its own text (the ideas list is full)", () => {
  assert.equal(codeText("full"), "The list is full. Remove some items or run herdr-ideas compact in a terminal.");
  assert.notEqual(codeText("full"), codeText("bogus"));
});
