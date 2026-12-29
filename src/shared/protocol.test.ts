import { test } from "node:test";
import assert from "node:assert/strict";
import { ERROR_CODES, parseClientMsg, type ClientMsg, type ErrorCode, type MemberAddForm, type ServerMsg } from "./protocol.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings.ts";
import type { Diag } from "./diag.ts";

const ok = (raw: string, expected: ClientMsg) => {
  const got = parseClientMsg(raw);
  assert.ok(got, `expected a message from ${raw}`);
  assert.deepEqual(got, expected);
};
const bad = (raw: string) =>
  assert.equal(parseClientMsg(raw), undefined, `expected undefined from ${raw}`);

test("parseClientMsg: valid messages round-trip", () => {
  ok('{"t":"list.sub"}', { t: "list.sub" });
  ok('{"t":"tree.sub","session":"default"}', { t: "tree.sub", session: "default" });
  ok('{"t":"tree.unsub","session":"webui-test-1"}', { t: "tree.unsub", session: "webui-test-1" });
  ok('{"t":"term.open","sid":1,"session":"default","pane":"w1:p1","instance":"i123"}',
    { t: "term.open", sid: 1, session: "default", pane: "w1:p1", instance: "i123" });
  ok('{"t":"term.control","sid":7}', { t: "term.control", sid: 7 });
  ok('{"t":"term.control","sid":7,"fill":"use"}', { t: "term.control", sid: 7, fill: "use" });
  ok('{"t":"term.control","sid":7,"fill":"idle"}', { t: "term.control", sid: 7, fill: "idle" });
  ok('{"t":"term.takeover","sid":7}', { t: "term.takeover", sid: 7 });
  ok('{"t":"term.input","sid":7,"lease":3,"data":"ls\\r"}', { t: "term.input", sid: 7, lease: 3, data: "ls\r" });
  ok('{"t":"term.resize","sid":7,"lease":3,"cols":120,"rows":40}', { t: "term.resize", sid: 7, lease: 3, cols: 120, rows: 40 });
  ok('{"t":"term.release","sid":7}', { t: "term.release", sid: 7 });
  ok('{"t":"term.close","sid":7}', { t: "term.close", sid: 7 });
  ok('{"t":"session.stop","name":"default","typedName":"default"}',
    { t: "session.stop", name: "default", typedName: "default" });
  ok('{"t":"pane.history","session":"default","pane":"w1:p1","instance":"boot-1-1"}',
    { t: "pane.history", session: "default", pane: "w1:p1", instance: "boot-1-1" });
});

test("parseClientMsg: rejects malformed and unknown shapes", () => {
  bad("not json");
  bad("null");
  bad("42");
  bad("[]");
  bad("{}"); // missing t
  bad('{"t":"nope"}'); // unknown t
  bad('{"t":42}');
  bad('{"t":"term.close"}'); // missing sid
  bad('{"t":"term.close","sid":"7"}'); // non-integer sid
  bad('{"t":"term.close","sid":1.5}'); // non-integer sid
  bad('{"t":"term.control","sid":1.5}');
  bad('{"t":"term.control","sid":7,"fill":"x"}'); // unknown fill word
  bad('{"t":"term.control","sid":7,"fill":true}'); // fill is a word
  bad('{"t":"term.takeover","sid":7,"fill":"use"}'); // takeover carries no fill
  bad('{"t":"term.takeover","sid":7,"fill":"idle"}');
  bad('{"t":"term.takeover","sid":7,"fill":null}');
  bad('{"t":"term.input","sid":7}'); // missing lease and data
  bad('{"t":"term.input","sid":7,"lease":3}'); // missing data
  bad('{"t":"term.input","sid":7,"lease":"3","data":"x"}'); // non-integer lease
  bad('{"t":"term.resize","sid":7,"lease":3,"cols":80.5,"rows":24}');
  bad('{"t":"term.resize","sid":7,"lease":3,"cols":80,"rows":null}');
  bad('{"t":"term.open","sid":7,"session":"default","instance":"i"}'); // missing pane
  bad('{"t":"term.open","sid":7,"pane":"w1:p1","instance":"i"}'); // missing session
  bad('{"t":"term.open","sid":7,"session":"default","pane":"w1:p1"}'); // missing instance
  bad('{"t":"tree.sub","session":"../x"}'); // invalid session name
  bad('{"t":"term.open","sid":7,"session":"default","pane":"-x","instance":"i"}'); // invalid pane id
  bad('{"t":"session.stop","name":"default"}'); // missing typedName
  bad('{"t":"session.stop","name":"default","typedName":42}');
  bad('{"t":"pane.history","session":"default","pane":"w1:p1"}'); // missing instance
  ok('{"t":"pane.history","session":"default","pane":"w1:p1","instance":"i","ansi":true}',
    { t: "pane.history", session: "default", pane: "w1:p1", instance: "i", ansi: true }); // scroll spike: colours on
  ok('{"t":"pane.history","session":"default","pane":"w1:p1","instance":"i","ansi":false}',
    { t: "pane.history", session: "default", pane: "w1:p1", instance: "i", ansi: false });
  bad('{"t":"pane.history","session":"default","pane":"w1:p1","instance":"i","ansi":"true"}'); // non-boolean
  bad('{"t":"pane.history","session":"default","pane":"w1:p1","instance":"i","ansi":1}');
  bad('{"t":"pane.history","session":"default","pane":"w1:p1","instance":"i","ansi":null}');
  bad('{"t":"pane.history","session":"../x","pane":"w1:p1","instance":"i"}');
  bad('{"t":"pane.history","session":"default","pane":"-x","instance":"i"}');
  bad('{"t":"pane.history","session":"default","pane":"w1:p1","instance":""}');
});

test("parseClientMsg: term.input data over 1 MB is rejected", () => {
  const data = "a".repeat(1024 * 1024 + 1);
  bad(JSON.stringify({ t: "term.input", sid: 1, lease: 0, data }));
  ok(JSON.stringify({ t: "term.input", sid: 1, lease: 0, data: "a".repeat(1024 * 1024) }),
    { t: "term.input", sid: 1, lease: 0, data: "a".repeat(1024 * 1024) });
});

// --- session lifecycle messages (lifecycle spec) ----------------------------------------------

// --- settings messages (settings panel spec) ------------------------------------------------

test("settings messages round-trip", () => {
  ok('{"t":"settings.sub"}', { t: "settings.sub" });
  ok('{"t":"settings.set","key":"palette","value":"dark"}', { t: "settings.set", key: "palette", value: "dark" });
  ok('{"t":"settings.set","key":"palette","value":"auto"}', { t: "settings.set", key: "palette", value: "auto" });
  ok('{"t":"settings.set","key":"alertDelay","value":"5"}', { t: "settings.set", key: "alertDelay", value: "5" }); // the delay is a settings.set key like the palette
});

test("settings.set rejects malformed shapes", () => {
  bad('{"t":"settings.set","key":"palette"}'); // missing value
  bad('{"t":"settings.set","value":"dark"}'); // missing key
  bad('{"t":"settings.set","key":5,"value":"dark"}'); // non-string key
  bad('{"t":"settings.set","key":"palette","value":5}'); // non-string value
  bad('{"t":"settings.set","key":"palette","value":""}'); // empty value
  bad('{"t":"settings.set","key":"palette","value":"' + "a".repeat(33) + '"}'); // over-long value
  bad('{"t":"settings.set","key":"palette","value":"dark","extra":1}'); // extra field
  bad('{"t":"settings.sub","x":1}'); // extra field
  bad('{"t":"settings.set","key":"palette","value":null}');
  ok('{"t":"settings.set","key":"palette","value":"' + "a".repeat(32) + '"}',
    { t: "settings.set", key: "palette", value: "a".repeat(32) }); // 32 chars: the store validates the enum
});

test("a settings ServerMsg carries Settings", () => {
  const msg: { t: "settings"; settings: Settings } = { t: "settings", settings: DEFAULT_SETTINGS };
  assert.equal(msg.settings.palette, "auto");
});

test("parseClientMsg: session lifecycle messages round-trip", () => {
  ok('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev"}',
    { t: "session.new", name: "webui-test-1", cwd: "/home/u/dev" });
  ok('{"t":"session.start","name":"webui-test-1"}', { t: "session.start", name: "webui-test-1" });
  ok('{"t":"session.delete","name":"webui-test-1","typedName":"webui-test-1"}',
    { t: "session.delete", name: "webui-test-1", typedName: "webui-test-1" });
});

test("session.new rejects relative cwd, NUL, C0, 4097 bytes", () => {
  bad('{"t":"session.new","name":"s","cwd":"relative/path"}');
  bad('{"t":"session.new","name":"s","cwd":"home/u"}'); // no leading slash
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/a\u0000b" })); // NUL
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/a\u0001b" })); // C0
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/a\nb" })); // C0
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/" + "a".repeat(4097) })); // 4097 bytes
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/" + "\u00e9".repeat(2049) })); // 4098 UTF-8 bytes in 2049 chars
  bad('{"t":"session.new","cwd":"/x"}'); // missing name
  bad('{"t":"session.new","name":"../x","cwd":"/x"}');
  bad('{"t":"session.new","name":"s","cwd":5}');
  ok(JSON.stringify({ t: "session.new", name: "s", cwd: "/" + "a".repeat(4095) }),
    { t: "session.new", name: "s", cwd: "/" + "a".repeat(4095) }); // exactly 4096 bytes
  ok(JSON.stringify({ t: "session.new", name: "s", cwd: "/" + "\u00e9".repeat(2047) }),
    { t: "session.new", name: "s", cwd: "/" + "\u00e9".repeat(2047) }); // 4095 bytes in 2048 chars
});

test("typedName over 64 is rejected", () => {
  bad('{"t":"session.delete","name":"s","typedName":"' + "a".repeat(65) + '"}');
  bad('{"t":"session.delete","name":"s"}'); // missing typedName
  bad('{"t":"session.delete","name":"s","typedName":""}');
  bad('{"t":"session.delete","name":"s","typedName":42}');
  ok('{"t":"session.delete","name":"s","typedName":"' + "a".repeat(64) + '"}',
    { t: "session.delete", name: "s", typedName: "a".repeat(64) });
  // session.stop gets the same cap: a name is at most 64 chars, longer cannot ever confirm
  bad('{"t":"session.stop","name":"s","typedName":"' + "a".repeat(65) + '"}');
});

test("session.start and session.delete validate names", () => {
  bad('{"t":"session.start"}');
  bad('{"t":"session.start","name":""}');
  bad('{"t":"session.start","name":"../x"}');
  bad('{"t":"session.start","name":"a/b"}');
  bad('{"t":"session.start","name":"-x"}');
  bad('{"t":"session.start","name":5}');
  bad('{"t":"session.delete","typedName":"x"}'); // missing name
  bad('{"t":"session.delete","name":"a/b","typedName":"a/b"}');
  bad('{"t":"session.delete","name":"-x","typedName":"-x"}');
  ok('{"t":"session.start","name":"x.service"}', { t: "session.start", name: "x.service" });
});

// --- push and view messages (push notifications spec) --------------------------------------

const EP = "https://fcm.googleapis.com/fcm/send/abc:APA91x";
const P256DH = "A".repeat(87);
const AUTH = "B".repeat(22);

test("push and view messages round-trip", () => {
  ok('{"t":"push.sub"}', { t: "push.sub" });
  ok(JSON.stringify({ t: "push.sub", endpoint: EP }), { t: "push.sub", endpoint: EP });
  ok(JSON.stringify({ t: "push.add", endpoint: EP, p256dh: P256DH, auth: AUTH }),
    { t: "push.add", endpoint: EP, p256dh: P256DH, auth: AUTH });
  ok(JSON.stringify({ t: "push.remove", endpoint: EP }), { t: "push.remove", endpoint: EP });
  ok(JSON.stringify({ t: "push.test", endpoint: EP }), { t: "push.test", endpoint: EP });
  ok('{"t":"view"}', { t: "view" });
  ok('{"t":"view","session":"webui-test-1","tab":"w1:t1"}', { t: "view", session: "webui-test-1", tab: "w1:t1" });
});

test("push messages reject malformed shapes", () => {
  bad('{"t":"push.sub","endpoint":""}'); // empty endpoint
  bad(JSON.stringify({ t: "push.sub", endpoint: "a".repeat(2049) })); // over-long endpoint
  bad(JSON.stringify({ t: "push.sub", endpoint: EP + " x" })); // space in endpoint
  bad(JSON.stringify({ t: "push.sub", endpoint: EP + "\nx" })); // newline in endpoint
  bad(JSON.stringify({ t: "push.sub", endpoint: 5 })); // non-string endpoint
  bad('{"t":"push.add","endpoint":"' + EP + '","p256dh":"' + P256DH + '"}'); // missing auth
  bad(JSON.stringify({ t: "push.add", endpoint: EP, p256dh: "A".repeat(86), auth: AUTH }));
  bad(JSON.stringify({ t: "push.add", endpoint: EP, p256dh: "A".repeat(88), auth: AUTH }));
  bad(JSON.stringify({ t: "push.add", endpoint: EP, p256dh: P256DH, auth: "B+".repeat(11) })); // '+' in auth
  bad(JSON.stringify({ t: "push.add", endpoint: EP, p256dh: P256DH, auth: ("B".repeat(20) + "==") })); // '=' in auth
  bad(JSON.stringify({ t: "push.add", endpoint: EP, p256dh: P256DH, auth: AUTH, extra: 1 })); // extra field
  bad('{"t":"push.remove"}'); // missing endpoint
  bad('{"t":"push.test","p256dh":"' + P256DH + '"}'); // wrong field
  bad(JSON.stringify({ t: "push.remove", endpoint: "a".repeat(2049) }));
});

test("view is {} alone or a full session+tab pair, strictly", () => {
  bad('{"t":"view","session":"webui-test-1"}'); // half pair
  bad('{"t":"view","tab":"w1:t1"}'); // half pair
  bad('{"t":"view","session":"webui-test-1","tab":"x"}'); // bad tab
  bad('{"t":"view","session":"../x","tab":"w1:t1"}'); // bad session
  bad('{"t":"view","session":"webui-test-1","tab":"w1:t1","extra":1}'); // extra key
  bad('{"t":"view","session":5,"tab":"w1:t1"}'); // non-string session
  bad('{"t":"view","session":"webui-test-1","tab":null}'); // non-string tab
});

// --- reply-box messages (reply box spec) --------------------------------------------------------

test("pane.prompt round-trips; empty text parses (shape and ceiling only)", () => {
  ok(JSON.stringify({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1", gen: "0a1b2c3d", text: "Reply with ok." }),
    { t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1", gen: "0a1b2c3d", text: "Reply with ok." });
  ok(JSON.stringify({ t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "i", gen: "ffffffff", text: "" }),
    { t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "i", gen: "ffffffff", text: "" });
  ok(JSON.stringify({ t: "pane.prompt", session: "s", pane: "w1:p1", instance: "i", gen: "0a1b2c3d", text: "a".repeat(16000) }),
    { t: "pane.prompt", session: "s", pane: "w1:p1", instance: "i", gen: "0a1b2c3d", text: "a".repeat(16000) });
  const res: ServerMsg = { t: "prompt.result", session: "webui-test-1", pane: "w1:p1" };
  assert.equal(res.t, "prompt.result");
});

test("pane.prompt rejects malformed shapes", () => {
  const base = { t: "pane.prompt", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1", gen: "0a1b2c3d", text: "hi" };
  bad(JSON.stringify({ ...base, extra: 1 })); // extra key
  bad(JSON.stringify({ ...base, gen: undefined }));
  const noGen = { ...base } as Record<string, unknown>;
  delete noGen.gen;
  bad(JSON.stringify(noGen)); // missing gen
  bad(JSON.stringify({ ...base, gen: "0a1b2c3" })); // 7 chars
  bad(JSON.stringify({ ...base, gen: "0A1B2C3D" })); // uppercase
  bad(JSON.stringify({ ...base, gen: "0a1b2c3d4" })); // 9 chars
  bad(JSON.stringify({ ...base, gen: "not hex!" }));
  bad(JSON.stringify({ ...base, session: "../x" }));
  bad(JSON.stringify({ ...base, pane: "x" }));
  bad(JSON.stringify({ ...base, instance: "" }));
  bad(JSON.stringify({ ...base, instance: "a".repeat(129) }));
  bad(JSON.stringify({ ...base, text: 5 }));
  bad(JSON.stringify({ ...base, text: null }));
  bad(JSON.stringify({ ...base, text: "a".repeat(16001) })); // over the raw ceiling
});

test("ERROR_CODES contains blocked, unconfirmed and draft; the ErrorCode union is exactly the list", () => {
  assert.ok(ERROR_CODES.includes("blocked"));
  assert.ok(ERROR_CODES.includes("unconfirmed"));
  assert.ok(ERROR_CODES.includes("draft"), "lc94-b29a: draft is a protocol error code");
  // compile-time: every ErrorCode literal is in this list (add one there -> tsc fails here)
  const all = ["bad_request", "forbidden", "not_found", "busy", "limit", "failed", "incompatible", "exists", "agent_unavailable", "timeout", "blocked", "unconfirmed", "draft", "full", "no_conversation"] as const;
  type Missing = Exclude<ErrorCode, (typeof all)[number]>;
  const _missing: Missing extends never ? true : never = true;
  assert.ok(_missing);
  for (const c of all) assert.ok(ERROR_CODES.includes(c), `${c} in ERROR_CODES`);
  assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length, "no duplicates");
});

test("session.new cwd also rejects DEL, C1 and bidi controls", () => {
  for (const cwd of ["/a\u007fb", "/a\u0080b", "/a\u009fb", "/a\u202ab", "/a\u2066b"]) {
    bad(JSON.stringify({ t: "session.new", name: "s", cwd }));
  }
  ok(JSON.stringify({ t: "session.new", name: "s", cwd: "/aéb" }), { t: "session.new", name: "s", cwd: "/aéb" });
});

// --- settings.order (session order spec) --------------------------------------------------------

test("settings.order round-trips strictly (length before elements, duplicates refused)", () => {
  ok('{"t":"settings.order","order":["b","a"]}', { t: "settings.order", order: ["b", "a"] });
  ok('{"t":"settings.order","order":[]}', { t: "settings.order", order: [] }); // empty = Reset to automatic
  ok('{"t":"settings.order","order":' + JSON.stringify(Array.from({ length: 200 }, (_, i) => `s${i}`)) + '}',
    { t: "settings.order", order: Array.from({ length: 200 }, (_, i) => `s${i}`) });
  bad('{"t":"settings.order","order":["b","a"],"x":1}'); // extra key
  bad('{"t":"settings.order"}'); // missing order
  bad('{"t":"settings.order","order":"a"}');
  bad(JSON.stringify({ t: "settings.order", order: Array.from({ length: 201 }, () => 5) })); // length refused BEFORE the elements
  bad('{"t":"settings.order","order":["../x"]}'); // an invalid element
  bad('{"t":"settings.order","order":["a","a"]}'); // a duplicate
  ok('{"t":"settings.set","key":"sessionOrder","value":"x"}', { t: "settings.set", key: "sessionOrder", value: "x" }); // parses; the store refuses later
});

// --- tab.rename (tab rename spec) ----------------------------------------------------------------

test("tab.rename round-trips strictly (shape and ceiling only; an empty label parses)", () => {
  ok(JSON.stringify({ t: "tab.rename", session: "webui-test-1", tab: "w1:t1", instance: "boot-1-1", label: "Build tab" }),
    { t: "tab.rename", session: "webui-test-1", tab: "w1:t1", instance: "boot-1-1", label: "Build tab" });
  ok(JSON.stringify({ t: "tab.rename", session: "webui-test-1", tab: "w1:t1", instance: "i", label: "" }),
    { t: "tab.rename", session: "webui-test-1", tab: "w1:t1", instance: "i", label: "" }); // emptiness is the handler's
  ok(JSON.stringify({ t: "tab.rename", session: "s", tab: "w1:t1", instance: "i", label: "a".repeat(200) }),
    { t: "tab.rename", session: "s", tab: "w1:t1", instance: "i", label: "a".repeat(200) }); // the raw ceiling
  const res: ServerMsg = { t: "tab.rename.result", session: "webui-test-1", tab: "w1:t1" };
  assert.equal(res.t, "tab.rename.result");
});

test("tab.rename rejects malformed shapes", () => {
  const base = { t: "tab.rename", session: "webui-test-1", tab: "w1:t1", instance: "boot-1-1", label: "x" };
  bad(JSON.stringify({ ...base, extra: 1 })); // extra key
  bad(JSON.stringify({ ...base, from: "build" })); // spike D3: ids are not reused -> a from key is REFUSED
  const noLabel = { ...base } as Record<string, unknown>;
  delete noLabel.label;
  bad(JSON.stringify(noLabel)); // missing label
  bad(JSON.stringify({ ...base, session: "../x" }));
  bad(JSON.stringify({ ...base, tab: "w1:p1" })); // a pane id is not a tab id
  bad(JSON.stringify({ ...base, tab: "x" }));
  bad(JSON.stringify({ ...base, instance: "" }));
  bad(JSON.stringify({ ...base, instance: "a".repeat(129) }));
  bad(JSON.stringify({ ...base, label: 5 }));
  bad(JSON.stringify({ ...base, label: null }));
  bad(JSON.stringify({ ...base, label: "a".repeat(201) })); // over the raw ceiling
});

// --- settings.put (settings put groundwork) --------------------------------------------------------

test("settings.put round-trips with the validated value; hostile shapes are undefined", () => {
  ok('{"t":"settings.put","key":"usageAlert","value":{"on":false}}', { t: "settings.put", key: "usageAlert", value: { on: false } });
  ok('{"t":"settings.put","key":"usageAlert","value":{"on":true}}', { t: "settings.put", key: "usageAlert", value: { on: true } });
  bad('{"t":"settings.put","key":"usageAlert","value":{"on":false},"x":1}'); // extra key
  bad('{"t":"settings.put","key":"nope","value":{"on":false}}'); // unknown key
  bad('{"t":"settings.put","key":"__proto__","value":{"on":false}}'); // prototype key
  bad('{"t":"settings.put","key":"toString","value":{"on":false}}');
  bad('{"t":"settings.put","key":"usageAlert"}'); // missing value
  bad('{"t":"settings.put","key":"usageAlert","value":{"on":"yes"}}'); // invalid value
  bad('{"t":"settings.put","key":"usageAlert","value":true}');
  ok('{"t":"settings.set","key":"palette","value":"dark"}', { t: "settings.set", key: "palette", value: "dark" }); // unchanged
  ok('{"t":"settings.order","order":[]}', { t: "settings.order", order: [] }); // unchanged
});

// --- team start (start team spec, B1) -------------------------------------------------------------

test("session.new without team is byte-identical to today; with team it is strict", () => {
  ok('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev"}', { t: "session.new", name: "webui-test-1", cwd: "/home/u/dev" });
  const solo = parseClientMsg('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev"}');
  assert.ok(solo && !("team" in solo), "no team key on the wire result");
  ok('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev","team":{"roles":["explorer","backend","tests"]}}',
    { t: "session.new", name: "webui-test-1", cwd: "/home/u/dev", team: { roles: ["explorer", "backend", "tests"] } });
  // a team tightens the name to 41 and the path to TEAM_PATH_RE; without one today's rules hold
  bad(JSON.stringify({ t: "session.new", name: "a".repeat(42), cwd: "/x", team: { roles: ["a"] } }));
  ok(JSON.stringify({ t: "session.new", name: "a".repeat(42), cwd: "/x" }), { t: "session.new", name: "a".repeat(42), cwd: "/x" }); // 42 chars without a team: today's rule
  bad(JSON.stringify({ t: "session.new", name: "webui-test-1", cwd: "/a b", team: { roles: ["a"] } }));
  ok('{"t":"session.new","name":"webui-test-1","cwd":"/a b"}', { t: "session.new", name: "webui-test-1", cwd: "/a b" }); // a space without a team: today's rule
  // every invalid team shape is a parse failure, never Solo
  for (const team of [null, [], {}, { roles: [] }, { roles: ["a", "a"] }, { roles: "a" }, { roles: ["Evil"] }, { roles: ["-x"] }, { roles: Array.from({ length: 17 }, (_, i) => `r${i}`) }, { roles: ["a"], extra: 1 }] as unknown[]) {
    bad(JSON.stringify({ t: "session.new", name: "webui-test-1", cwd: "/x", team }));
  }
  // [lc51] models ride along on the team key: kept when well-shaped, the whole message refused otherwise
  ok(JSON.stringify({ t: "session.new", name: "webui-test-1", cwd: "/x", team: { roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" } } }),
    { t: "session.new", name: "webui-test-1", cwd: "/x", team: { roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" } } });
  for (const team of [
    { roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" }, extra: 1 }, // a third team key
    { roles: ["backend"], models: { lead: "a=b" } },      // a bad model value
    { roles: ["backend"], models: { frontend: "m" } },    // a key outside roles
    { roles: ["backend"], models: {} },                   // an empty override map
    { roles: ["backend"], models: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`r${i}`, "m"])) }, // keys outside the roles (the cap itself is pinned in team.test.ts)
  ] as unknown[]) {
    bad(JSON.stringify({ t: "session.new", name: "webui-test-1", cwd: "/x", team }));
  }
  const prog: ServerMsg = { t: "session.progress", name: "webui-test-1", step: "team", why: "off", team: { started: 0, failed: [], reason: "timeout" } };
  assert.equal(prog.step, "team");
});

test("team.catalog round-trips and refuses extras", () => {
  ok('{"t":"team.catalog"}', { t: "team.catalog" });
  bad('{"t":"team.catalog","x":1}');
  const reply: ServerMsg = { t: "team.catalog", roles: [{ key: "backend", model: "m", lane: "l", available: true }] };
  assert.equal(reply.t, "team.catalog");
  const off: ServerMsg = { t: "team.catalog", roles: null };
  assert.equal(off.roles, null);
});

// --- ideas messages (ideas view spec, I0) ----------------------------------------------------------

test("parseClientMsg: ideas messages round-trip and refuse bad shapes", () => {
  ok('{"t":"ideas.sub","session":"webui-test-1"}', { t: "ideas.sub", session: "webui-test-1" });
  ok('{"t":"ideas.unsub","session":"webui-test-1"}', { t: "ideas.unsub", session: "webui-test-1" });
  ok('{"t":"ideas.add","session":"webui-test-1","kind":"task","text":"fix the bug"}',
    { t: "ideas.add", session: "webui-test-1", kind: "task", text: "fix the bug" });
  ok('{"t":"ideas.add","session":"webui-test-1","kind":"idea","text":""}', { t: "ideas.add", session: "webui-test-1", kind: "idea", text: "" }); // emptiness is the handler's call
  ok('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3d4","status":"doing"}',
    { t: "ideas.set", session: "webui-test-1", id: "a1b2c3d4", status: "doing" });
  ok('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3d4","note":"a note"}',
    { t: "ideas.set", session: "webui-test-1", id: "a1b2c3d4", note: "a note" });
  ok('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3d4","note":""}',
    { t: "ideas.set", session: "webui-test-1", id: "a1b2c3d4", note: "" }); // '' clears
  ok('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3d4","text":"new text"}',
    { t: "ideas.set", session: "webui-test-1", id: "a1b2c3d4", text: "new text" });
  ok('{"t":"ideas.drop","session":"webui-test-1","id":"a1b2c3d4"}',
    { t: "ideas.drop", session: "webui-test-1", id: "a1b2c3d4" });

  bad('{"t":"ideas.sub","session":"../x"}'); // invalid session
  bad('{"t":"ideas.sub","session":"webui-test-1","extra":1}'); // strict keys
  bad('{"t":"ideas.unsub"}'); // missing session
  bad('{"t":"ideas.add","session":"webui-test-1","kind":"epic","text":"x"}'); // unknown kind
  bad('{"t":"ideas.add","session":"webui-test-1","kind":"idea"}'); // missing text
  bad('{"t":"ideas.add","session":"webui-test-1","kind":"idea","text":42}');
  bad('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3","status":"doing"}'); // 6 hex
  bad('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3d45","status":"doing"}'); // 9 hex
  bad('{"t":"ideas.set","session":"webui-test-1","id":"A1B2C3D4","status":"doing"}'); // uppercase
  bad('{"t":"ideas.set","session":"webui-test-1","id":"a1b2c3d4","status":"idea"}'); // idea is a kind, not a status
  bad('{"t":"ideas.drop","session":"webui-test-1","id":"a1b2c3d4","note":"x"}'); // strict keys
});

test("parseClientMsg: ideas raw ceilings (the server normalises, the parser caps)", () => {
  ok('{"t":"ideas.add","session":"s1","kind":"idea","text":"' + "x".repeat(4000) + '"}',
    { t: "ideas.add", session: "s1", kind: "idea", text: "x".repeat(4000) }); // exactly 4000
  bad('{"t":"ideas.add","session":"s1","kind":"idea","text":"' + "x".repeat(4001) + '"}');
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","note":"' + "n".repeat(800) + '"}',
    { t: "ideas.set", session: "s1", id: "a1b2c3d4", note: "n".repeat(800) }); // exactly 800
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","note":"' + "n".repeat(801) + '"}');
});

test("parseClientMsg: ideas.set carries EXACTLY ONE change (status, optionally with a note; or text; or a note alone)", () => {
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","status":"planned","note":"n"}',
    { t: "ideas.set", session: "s1", id: "a1b2c3d4", status: "planned", note: "n" }); // status + note ok
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4"}'); // none: refused
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","text":"t","note":"n"}'); // text + note
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","text":"t","status":"doing"}'); // text + status
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","status":"doing","text":"t","note":"n"}'); // all three
});

test("ERROR_CODES gains full; ideas and a full error compile as ServerMsg", () => {
  assert.ok(ERROR_CODES.includes("full"), "the new code exists");
  const push: ServerMsg = { t: "ideas", session: "webui-test-1", items: [], doneTotal: 0, skipped: 0, state: "ok" };
  assert.equal(push.t, "ideas");
  const err: ServerMsg = { t: "error", code: "full", ref: "ideas:webui-test-1" };
  assert.equal(err.code, "full");
  const tooLarge: ServerMsg = { t: "ideas", session: "webui-test-1", items: [], doneTotal: 0, skipped: 3, state: "too_large" };
  assert.equal(tooLarge.state, "too_large");
  const kind: ClientMsg = { t: "ideas.add", session: "webui-test-1", kind: "later", text: "x" };
  assert.equal(kind.t, "ideas.add");
});

// --- pane.conversation (deep history [lc44]) -------------------------------------------------------

const CONV_BASE: { t: "pane.conversation"; session: string; pane: string; instance: string } = { t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1" };

test("parseClientMsg: pane.conversation parses with and without version; version is only present when sent", () => {
  ok(JSON.stringify(CONV_BASE), { ...CONV_BASE });
  ok(JSON.stringify({ ...CONV_BASE, version: "abc123" }), { ...CONV_BASE, version: "abc123" });
  const bare = parseClientMsg(JSON.stringify(CONV_BASE)) as Record<string, unknown>;
  assert.equal("version" in bare, false, "no version key when absent");
});

test("parseClientMsg: pane.conversation refusals (strict keys, shapes, version rules)", () => {
  bad(JSON.stringify({ ...CONV_BASE, extra: 1 })); // extra key
  bad(JSON.stringify({ t: "pane.conversation", session: "webui-test-1", pane: "w1:p1" })); // missing instance
  bad(JSON.stringify({ ...CONV_BASE, instance: "" }));
  bad(JSON.stringify({ ...CONV_BASE, instance: "i".repeat(129) }));
  bad(JSON.stringify({ ...CONV_BASE, session: "../x" })); // bad session name
  bad(JSON.stringify({ ...CONV_BASE, pane: "-x" })); // bad pane id
  for (const v of ["", "a".repeat(65), "ABC", "abcg", 5, null]) { // empty, 65 chars, uppercase, non-hex, a number
    bad(JSON.stringify({ ...CONV_BASE, version: v }));
  }
});

test("pane.conversation shapes, the history note and no_conversation compile as ServerMsg", () => {
  assert.ok(ERROR_CODES.includes("no_conversation"), "the new code exists");
  const reply: ServerMsg = { t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", text: "x", truncated: false, version: "abc" };
  assert.equal(reply.t, "pane.conversation");
  const same: ServerMsg = { t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", same: true, version: "abc" };
  assert.equal(same.t, "pane.conversation");
  const hist: ServerMsg = { t: "pane.history", session: "webui-test-1", pane: "w1:p1", text: "x", truncated: true, note: "text" };
  assert.equal(hist.note, "text");
  const err: ServerMsg = { t: "error", code: "no_conversation", ref: "conversation:webui-test-1/w1:p1" };
  assert.equal(err.code, "no_conversation");
  const ask: ClientMsg = { t: "pane.conversation", session: "webui-test-1", pane: "w1:p1", instance: "i" };
  assert.equal(ask.t, "pane.conversation");
});

// --- pane.lastmessage (reply dialog [lc61]) -------------------------------------------------------

const LAST_BASE: { t: "pane.lastmessage"; session: string; pane: string; instance: string } = { t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1" };

test("parseClientMsg: pane.lastmessage parses the exact frame and refuses bad fields or extra keys", () => {
  ok(JSON.stringify(LAST_BASE), { ...LAST_BASE });
  bad(JSON.stringify({ t: "pane.lastmessage", session: "webui-test-1", pane: "w1:p1" })); // missing instance
  bad(JSON.stringify({ ...LAST_BASE, instance: "" }));
  bad(JSON.stringify({ ...LAST_BASE, instance: "i".repeat(129) }));
  bad(JSON.stringify({ ...LAST_BASE, session: "../x" })); // bad session name
  bad(JSON.stringify({ ...LAST_BASE, pane: "-x" })); // bad pane id
  bad(JSON.stringify({ ...LAST_BASE, extra: 1 })); // extra key
  bad(JSON.stringify({ ...LAST_BASE, version: "abc123" })); // version is not part of this frame
});

// --- activity (activity feed spec, T4): [lc48] one write message (activity.clear) exists since then

test("parseClientMsg: activity.sub and activity.list carry nothing but t; every other activity.* is refused", () => {
  ok('{"t":"activity.sub"}', { t: "activity.sub" });
  ok('{"t":"activity.list"}', { t: "activity.list" });
  bad('{"t":"activity.sub","x":1}');
  bad('{"t":"activity.list","x":1}');
  bad('{"t":"activity.unsub"}');
  bad('{"t":"activity.add"}');
  bad('{"t":"activity.list2"}');
  bad('{"t":"activity."}');
  bad('{"t":"activity"}');
});

test("parseClientMsg: activity.clear is the ONE write message and carries nothing but t", () => {
  ok('{"t":"activity.clear"}', { t: "activity.clear" });
  bad('{"t":"activity.clear","x":1}');
  bad('{"t":"activity.clear","confirm":true}');
  bad('{"t":"activity.clearx"}');
  bad('{"t":"activity.Clear"}');
});

// --- diagnostics (diagnostics spec, [lc49]): one read-only ask, nothing but t
// The Diag type is validated in diag.test.ts; here only the MESSAGE shape.
const _diagShape: Diag = { uptimeS: 0, versions: {}, disks: [], cores: 0, memFreeB: 0, memTotalB: 0 };
void _diagShape;

test("parseClientMsg: diag.get carries nothing but t (type-level assignment)", () => {
  const m: ClientMsg = JSON.parse('{"t":"diag.get"}');
  assert.equal(m.t, "diag.get");
});

test("parseClientMsg: usage.today carries nothing but t (type-level assignment), extra keys refuse, non-exact usage.* cousins refuse", () => {
  const m: ClientMsg = JSON.parse('{"t":"usage.today"}');
  assert.equal(m.t, "usage.today");
  ok('{"t":"usage.today"}', { t: "usage.today" });
  bad('{"t":"usage.today","x":1}'); // extra key: answers the attributable error in the ws handler, not a silent parse
  bad('{"t":"usage.todayx"}');
  bad('{"t":"usage.todayy","detail":true}');
  bad('{"t":"usage.clear"}'); // read-only surface: no usage.* write exists
});

test("parseClientMsg: diag.get is refused with any extra key, and diag.* cousins stay refused", () => {
  ok('{"t":"diag.get"}', { t: "diag.get" });
  bad('{"t":"diag.get","x":1}');
  bad('{"t":"diag.getx"}');
  bad('{"t":"diag.get","detail":true}');
  bad('{"t":"diag.clear"}'); // read-only surface: no diag.* write exists
});

test("diag server message compiles as ServerMsg", () => {
  const s: ServerMsg = { t: "diag", diag: _diagShape };
  assert.equal(s.t, "diag");
});

test("activity server messages compile as ServerMsg", () => {
  const head: ServerMsg = { t: "activity.head", newest: 7 };
  assert.equal(head.newest, 7);
  const list: ServerMsg = { t: "activity", events: [], newest: 7 };
  assert.equal(list.t, "activity");
});

// --- work timeline ([lc54]): one read-only ask with a closed range
test("parseClientMsg: timeline.get takes exactly t + a known range", () => {
  ok('{"t":"timeline.get","range":"today"}', { t: "timeline.get", range: "today" });
  ok('{"t":"timeline.get","range":"7d"}', { t: "timeline.get", range: "7d" });
  ok('{"t":"timeline.get","range":"30d"}', { t: "timeline.get", range: "30d" });
  bad('{"t":"timeline.get"}');
  bad('{"t":"timeline.get","range":"90d"}');
  bad('{"t":"timeline.get","range":7}');
  bad('{"t":"timeline.get","range":"today","x":1}');
  bad('{"t":"timeline.Get","range":"today"}');
});

test("parseClientMsg: budget.get takes exactly t [lc55]", () => {
  ok('{"t":"budget.get"}', { t: "budget.get" });
  bad('{"t":"budget.get","x":1}');
  bad('{"t":"budget.Get"}');
});

test("parseClientMsg: queue.get takes exactly t and session [lc59]", () => {
  ok('{"t":"queue.get","session":"herdr-relay"}', { t: "queue.get", session: "herdr-relay" });
  bad('{"t":"queue.get"}');
  bad('{"t":"queue.get","session":1}');
  bad('{"t":"queue.get","session":"../x"}');
  bad('{"t":"queue.get","session":""}');
  bad('{"t":"queue.get","session":"herdr-relay","x":1}');
  bad('{"t":"queue.Get","session":"herdr-relay"}');
});

// --- pane.thread (team conversations [lc64]) ------------------------------------------------------

const THREAD_BASE: { t: "pane.thread"; session: string; pane: string; instance: string } = { t: "pane.thread", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1" };

test("[lc64] parseClientMsg: pane.thread parses with and without version; version is only present when sent", () => {
  ok(JSON.stringify(THREAD_BASE), { ...THREAD_BASE });
  ok(JSON.stringify({ ...THREAD_BASE, version: "abc123" }), { ...THREAD_BASE, version: "abc123" });
  const bare = parseClientMsg(JSON.stringify(THREAD_BASE)) as Record<string, unknown>;
  assert.equal("version" in bare, false, "no version key when absent");
  const parsed = parseClientMsg(JSON.stringify({ ...THREAD_BASE, version: "abc123" }))!;
  assert.deepEqual(parseClientMsg(JSON.stringify(parsed)), parsed, "round trip");
});

test("[lc64] parseClientMsg: pane.thread refusals (strict keys, shapes, version rules)", () => {
  bad(JSON.stringify({ ...THREAD_BASE, extra: 1 })); // extra key
  bad(JSON.stringify({ t: "pane.thread", session: "webui-test-1", pane: "w1:p1" })); // missing instance
  bad(JSON.stringify({ ...THREAD_BASE, instance: "" }));
  bad(JSON.stringify({ ...THREAD_BASE, instance: "i".repeat(129) }));
  bad(JSON.stringify({ ...THREAD_BASE, instance: 5 }));
  bad(JSON.stringify({ ...THREAD_BASE, instance: null }));
  bad(JSON.stringify({ ...THREAD_BASE, session: "../x" })); // bad session name
  bad(JSON.stringify({ ...THREAD_BASE, pane: "-x" })); // bad pane id
  for (const v of ["", "a".repeat(65), "XYZ", 5, null]) bad(JSON.stringify({ ...THREAD_BASE, version: v }));
});

// --- pane.thread.page (older messages [lc74]) -----------------------------------------------------

const PAGE_BASE: { t: "pane.thread.page"; session: string; pane: string; instance: string; before: number; skip: number } = {
  t: "pane.thread.page", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1", before: 1000, skip: 1,
};

test("[lc74] parseClientMsg: pane.thread.page parses exact keys, before integer >= 0, skip 1..256", () => {
  ok(JSON.stringify(PAGE_BASE), { ...PAGE_BASE });
  ok(JSON.stringify({ ...PAGE_BASE, before: 0 }), { ...PAGE_BASE, before: 0 });
  ok(JSON.stringify({ ...PAGE_BASE, before: Number.MAX_SAFE_INTEGER, skip: 256 }), { ...PAGE_BASE, before: Number.MAX_SAFE_INTEGER, skip: 256 });
  const parsed = parseClientMsg(JSON.stringify(PAGE_BASE))!;
  assert.deepEqual(parseClientMsg(JSON.stringify(parsed)), parsed, "round trip");
});

test("[lc74] parseClientMsg: pane.thread.page refusals (strict keys, numbers, shapes)", () => {
  bad(JSON.stringify({ ...PAGE_BASE, extra: 1 }));
  bad(JSON.stringify({ t: "pane.thread.page", session: "webui-test-1", pane: "w1:p1", instance: "boot-1-1", before: 1 })); // missing skip
  bad(JSON.stringify({ ...PAGE_BASE, skip: 0 }));
  bad(JSON.stringify({ ...PAGE_BASE, skip: 257 }));
  bad(JSON.stringify({ ...PAGE_BASE, skip: -1 }));
  bad(JSON.stringify({ ...PAGE_BASE, skip: 1.5 }));
  bad(JSON.stringify({ ...PAGE_BASE, skip: "1" }));
  bad(JSON.stringify({ ...PAGE_BASE, before: -1 }));
  bad(JSON.stringify({ ...PAGE_BASE, before: 1.5 }));
  bad(JSON.stringify({ ...PAGE_BASE, before: Number.MAX_SAFE_INTEGER + 1 }));
  bad(JSON.stringify({ ...PAGE_BASE, before: "1000" }));
  bad(JSON.stringify({ ...PAGE_BASE, instance: "" }));
  bad(JSON.stringify({ ...PAGE_BASE, instance: "i".repeat(129) }));
  bad(JSON.stringify({ ...PAGE_BASE, session: "../x" }));
  bad(JSON.stringify({ ...PAGE_BASE, pane: "-x" }));
});

// --- team.messages (team conversations [lc64]) ----------------------------------------------------

const FEED_BASE: { t: "team.messages"; session: string } = { t: "team.messages", session: "webui-test-1" };

test("[lc64] parseClientMsg: team.messages parses with and without version; version only present when sent", () => {
  ok(JSON.stringify(FEED_BASE), { ...FEED_BASE });
  ok(JSON.stringify({ ...FEED_BASE, version: "abc123" }), { ...FEED_BASE, version: "abc123" });
  const bare = parseClientMsg(JSON.stringify(FEED_BASE)) as Record<string, unknown>;
  assert.equal("version" in bare, false, "no version key when absent");
  const parsed = parseClientMsg(JSON.stringify({ ...FEED_BASE, version: "abc123" }))!;
  assert.deepEqual(parseClientMsg(JSON.stringify(parsed)), parsed, "round trip");
});

test("[lc64] parseClientMsg: team.messages refusals (strict keys, session shape, hex version)", () => {
  bad(JSON.stringify({ ...FEED_BASE, extra: 1 })); // extra key
  bad(JSON.stringify({ ...FEED_BASE, session: "../x" })); // bad session name
  bad(JSON.stringify({ ...FEED_BASE, session: "" }));
  for (const v of ["", "a".repeat(65), "XYZ", 5, null]) bad(JSON.stringify({ ...FEED_BASE, version: v }));
});

// --- [lc85-e3] ideas.add/set optional title, priority, task, archived ----------------------------------
test("lc85-e3 parseClientMsg: ideas.add/set accept the new optional fields and refuse bad shapes", () => {
  ok('{"t":"ideas.add","session":"s1","kind":"task","text":"t","title":"Ship presets","priority":"high","task":"lc85-e3"}',
    { t: "ideas.add", session: "s1", kind: "task", text: "t", title: "Ship presets", priority: "high", task: "lc85-e3" });
  ok('{"t":"ideas.add","session":"s1","kind":"idea","text":"t"}', { t: "ideas.add", session: "s1", kind: "idea", text: "t" }); // old call unchanged
  for (const extra of ['"title":5', '"priority":"urgent"', '"priority":""', '"task":"-x"', '"task":""', '"archived":true', '"junk":1']) {
    bad(`{"t":"ideas.add","session":"s1","kind":"idea","text":"t",${extra}}`);
  }
  bad('{"t":"ideas.add","session":"s1","kind":"idea","text":"t","title":"' + "t".repeat(401) + '"}');
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","title":"' + "t".repeat(400) + '"}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", title: "t".repeat(400) });
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","title":"' + "t".repeat(401) + '"}');
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","title":""}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", title: "" }); // '' clears
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","priority":"normal"}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", priority: "normal" });
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","priority":""}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", priority: "" }); // '' clears
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","priority":"urgent"}');
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","priority":null}');
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","task":"lc85-e3"}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", task: "lc85-e3" });
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","task":""}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", task: "" }); // '' clears
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","task":"-x"}');
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","task":"a b"}');
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","task":"' + "a".repeat(61) + '"}');
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","archived":true}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", archived: true });
  ok('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","archived":false}', { t: "ideas.set", session: "s1", id: "a1b2c3d4", archived: false });
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","archived":"yes"}');
  // EXACTLY ONE change still holds across the new fields
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","title":"a","priority":"high"}');
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","title":"a","text":"t"}');
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","archived":true,"status":"done"}');
  bad('{"t":"ideas.set","session":"s1","id":"a1b2c3d4","archived":true,"junk":1}');
});

// --- [lc94-p5a] members.get and member.add -------------------------------------------------------
const ADD_FORM: MemberAddForm = { name: "Pixel", avatar: "ada", role: "Frontend developer", model: "anthropic/m", text: "Build the screens." };
const ADD: ClientMsg = { t: "member.add", session: "webui-test-1", instance: "inst-1", op: "0123456789abcdef", form: ADD_FORM };
test("[lc94-p5a] parseClientMsg: members.get and member.add round-trip strictly", () => {
  ok('{"t":"members.get","session":"webui-test-1"}', { t: "members.get", session: "webui-test-1" });
  bad('{"t":"members.get"}');
  bad('{"t":"members.get","session":"webui-test-1","x":1}');
  bad('{"t":"members.get","session":"../x"}');
  ok(JSON.stringify(ADD), ADD);
  const full: ClientMsg = { ...ADD, form: { ...ADD_FORM, description: "Screens and layout.", template: "frontend", access: "read", thinking: "high" } };
  ok(JSON.stringify(full), full);
  bad(JSON.stringify({ ...ADD, extra: 1 }));
  bad(JSON.stringify({ ...ADD, op: "0123456789ABCDEF" }));
  bad(JSON.stringify({ ...ADD, op: "0123456789abcde" }));
  bad(JSON.stringify({ ...ADD, instance: "" }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, extra: 1 } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, name: "" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, avatar: "owner" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, role: "<lead>" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, model: "bad model" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, model: "" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, text: "" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, text: "x".repeat(16001) } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, text: "line\r\nnext" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, text: "bad </addendum>" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, description: "x".repeat(201) } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, template: "Bad Id" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, access: "admin" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, thinking: "max" } }));
  for (const k of ["name", "avatar", "role", "model", "text"] as const) {
    const f: Record<string, unknown> = { ...ADD_FORM }; delete f[k];
    bad(JSON.stringify({ ...ADD, form: f }));
  }
  bad(JSON.stringify({ ...ADD, form: [] }));
});

// --- [lc94-p7w] templates ------------------------------------------------------------------------
const TPL_FIELDS = {
  name: "Shop builder", avatar: "kit", role: "Backend developer", description: "Builds the APIs",
  text: "# Identity\nYou build the server.", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write",
} as const;
test("[lc94-p7w] parseClientMsg: templates.get, template.text, template.save, template.delete strict shapes", () => {
  ok('{"t":"templates.get"}', { t: "templates.get" });
  bad('{"t":"templates.get","x":1}');
  ok('{"t":"template.text","id":"architect"}', { t: "template.text", id: "architect" });
  bad('{"t":"template.text"}');
  bad('{"t":"template.text","id":"Bad Id"}');
  bad('{"t":"template.text","id":"architect","x":1}');
  const create: ClientMsg = { t: "template.save", op: "0123456789abcdef", template: TPL_FIELDS };
  ok(JSON.stringify(create), create);
  const update: ClientMsg = {
    t: "template.save", op: "fedcba9876543210", id: "shop-builder", rev: 2,
    template: { name: "Shop builder", avatar: "kit", role: "Backend developer", text: "# Identity\nYou build the server.", model: "claude-bridge/claude-sonnet-5-6", thinking: "high", access: "write" },
  };
  ok(JSON.stringify(update), update);
  ok('{"t":"template.delete","id":"shop-builder","rev":2}', { t: "template.delete", id: "shop-builder", rev: 2 });
  const bads: unknown[] = [
    { ...create, op: "0123456789ABCDEF" }, { ...create, op: "0123456789abcde" }, { ...create, extra: 1 },
    { ...create, id: "shop-builder" }, { ...create, rev: 1 }, { ...create, id: "shop-builder", rev: 0 },
    { ...create, id: "Bad Id", rev: 1 }, { ...create, id: "shop-builder", rev: 1.5 },
    { ...create, template: { ...TPL_FIELDS, extra: 1 } }, { ...create, template: { ...TPL_FIELDS, text: "" } },
    { ...create, template: { ...TPL_FIELDS, text: "bad </addendum>" } }, { ...create, template: { ...TPL_FIELDS, name: "A<b" } },
    { t: "template.delete", id: "shop-builder" }, { t: "template.delete", id: "shop-builder", rev: 0 },
    { t: "template.delete", id: "Bad Id", rev: 1 }, { t: "template.delete", id: "shop-builder", rev: 1, extra: 1 },
  ];
  for (const m of bads) bad(JSON.stringify(m));
});

// --- [lc94-p5b] edit, text, activate, restart, order --------------------------------------------
test("[lc94-p5b] parseClientMsg: member.edit/text/activate/restart and team.order strict shapes", () => {
  const op = "0123456789abcdef";
  const edit: ClientMsg = { t: "member.edit", session: "shop", instance: "inst-1", op, key: "frontend", rev: 2, patch: { name: "Ada", avatar: "ada", role: "Frontend developer", description: "Builds screens", text: "Role text.", model: "anthropic/m" } };
  ok(JSON.stringify(edit), edit);
  const leadEdit: ClientMsg = { t: "member.edit", session: "shop", instance: "inst-1", op, key: "lead", rev: 0, patch: { name: "Milo", model: "anthropic/m" } };
  ok(JSON.stringify(leadEdit), leadEdit);
  // description may be empty; empty patch refused
  assert.ok(parseClientMsg(JSON.stringify({ ...edit, patch: { description: "" } })));
  bad(JSON.stringify({ ...edit, patch: {} }));
  bad(JSON.stringify({ ...edit, patch: [] }));
  bad(JSON.stringify({ ...edit, patch: { extra: 1 } }));
  bad(JSON.stringify({ ...edit, patch: { name: "A<b" } }));
  bad(JSON.stringify({ ...edit, patch: { role: "" } }));
  bad(JSON.stringify({ ...edit, patch: { avatar: "owner" } }));
  bad(JSON.stringify({ ...edit, patch: { description: "x".repeat(201) } }));
  bad(JSON.stringify({ ...edit, patch: { text: "" } }));
  bad(JSON.stringify({ ...edit, patch: { text: "bad </addendum>" } }));
  bad(JSON.stringify({ ...edit, patch: { model: "bad model" } }));
  bad(JSON.stringify({ ...edit, rev: -1 }));
  bad(JSON.stringify({ ...edit, rev: 1.5 }));
  bad(JSON.stringify({ ...edit, key: "bad key" }));
  bad(JSON.stringify({ ...edit, op: "ABCDEF0123456789" }));
  bad(JSON.stringify({ ...edit, extra: 1 }));
  ok('{"t":"member.text","session":"shop","key":"frontend"}', { t: "member.text", session: "shop", key: "frontend" });
  ok('{"t":"member.text","session":"shop","key":"lead"}', { t: "member.text", session: "shop", key: "lead" });
  bad('{"t":"member.text","session":"shop"}');
  bad('{"t":"member.text","session":"shop","key":"bad key"}');
  bad('{"t":"member.text","session":"shop","key":"frontend","x":1}');
  ok(JSON.stringify({ t: "member.activate", session: "shop", instance: "inst-1", op }), { t: "member.activate", session: "shop", instance: "inst-1", op });
  bad(JSON.stringify({ t: "member.activate", session: "shop", instance: "inst-1", op, x: 1 }));
  ok(JSON.stringify({ t: "member.restart", session: "shop", instance: "inst-1", op, key: "frontend" }), { t: "member.restart", session: "shop", instance: "inst-1", op, key: "frontend" });
  bad(JSON.stringify({ t: "member.restart", session: "shop", instance: "inst-1", op, key: "bad key" }));
  bad(JSON.stringify({ t: "member.restart", session: "shop", instance: "inst-1", op }));
  const order: ClientMsg = { t: "team.order", session: "shop", rev: 3, sort: "name", order: ["frontend", "backend"] };
  ok(JSON.stringify(order), order);
  ok(JSON.stringify({ t: "team.order", session: "shop", rev: 0, sort: "manual", order: [] }), { t: "team.order", session: "shop", rev: 0, sort: "manual", order: [] });
  bad(JSON.stringify({ ...order, sort: "size" }));
  bad(JSON.stringify({ ...order, rev: -1 }));
  bad(JSON.stringify({ ...order, order: ["frontend", "frontend"] }));
  bad(JSON.stringify({ ...order, order: ["bad key"] }));
  bad(JSON.stringify({ ...order, order: "frontend" }));
  bad(JSON.stringify({ ...order, extra: 1 }));
});


// --- [lc94-p5c] check, remove, keep, former thread, copyOf ---------------------------------------
test("[lc94-p5c] parseClientMsg: member.check/remove/keep, former pane.thread and copyOf strict shapes", () => {
  const op = "0123456789abcdef";
  const facts = "a".repeat(64);
  const check: ClientMsg = { t: "member.check", session: "shop", instance: "inst-1", key: "frontend" };
  ok(JSON.stringify(check), check);
  ok(JSON.stringify({ ...check, key: "lead" }), { ...check, key: "lead" });
  bad(JSON.stringify({ ...check, extra: 1 }));
  bad(JSON.stringify({ ...check, key: "bad key" }));
  bad(JSON.stringify({ ...check, instance: "" }));
  const remove: ClientMsg = { t: "member.remove", session: "shop", instance: "inst-1", op, key: "frontend", facts, mode: "now" };
  ok(JSON.stringify(remove), remove);
  const whenFree: ClientMsg = { ...remove, mode: "when_free" };
  ok(JSON.stringify(whenFree), whenFree);
  const nowMove: ClientMsg = { ...remove, moveTo: "backend" };
  ok(JSON.stringify(nowMove), nowMove);
  bad(JSON.stringify({ ...whenFree, moveTo: "backend" }));
  bad(JSON.stringify({ ...nowMove, moveTo: "bad key" }));
  bad(JSON.stringify({ ...remove, facts: "a".repeat(63) }));
  bad(JSON.stringify({ ...remove, facts: "A".repeat(64) }));
  bad(JSON.stringify({ ...remove, mode: "later" }));
  bad(JSON.stringify({ ...remove, moveTo: "lead" }));
  bad(JSON.stringify({ ...remove, extra: 1 }));
  bad(JSON.stringify({ ...remove, key: "bad key" }));

  const keep: ClientMsg = { t: "member.keep", session: "shop", op, key: "frontend" };
  ok(JSON.stringify(keep), keep);
  bad(JSON.stringify({ ...keep, instance: "inst-1" }));
  bad(JSON.stringify({ ...keep, op: "short" }));
  bad(JSON.stringify({ ...keep, key: "bad key" }));
  const former: ClientMsg = { t: "pane.thread", session: "shop", former: "frontend" };
  ok(JSON.stringify(former), former);
  ok(JSON.stringify({ ...former, version: "abc123" }), { ...former, version: "abc123" });
  bad(JSON.stringify({ ...former, pane: "w1:p1" }));
  bad(JSON.stringify({ ...former, instance: "inst-1" }));
  bad(JSON.stringify({ ...former, former: "lead" }));
  bad(JSON.stringify({ ...former, former: "bad key" }));
  bad(JSON.stringify({ ...former, version: "zz" }));
  const copy: ClientMsg = { ...ADD, form: { ...ADD_FORM, copyOf: "frontend" } };
  ok(JSON.stringify(copy), copy);
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, copyOf: "lead" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, copyOf: "bad key" } }));
  bad(JSON.stringify({ ...ADD, form: { ...ADD_FORM, copyOf: 1 } }));
});


// --- [lc94-p13] team extras in session.new ------------------------------------------------------
test("[lc94-p13] parseClientMsg: session.new team extras (with roles, empty roles, limits, strict keys)", () => {
  const base = { t: "session.new", name: "shop", cwd: "/shop" };
  const team = { roles: ["backend"], extras: ["backend-developer", "my-template"] };
  const withExtras: ClientMsg = { ...base, team } as ClientMsg;
  ok(JSON.stringify(withExtras), withExtras);
  const onlyExtras: ClientMsg = { ...base, team: { roles: [], extras: ["my-template"] } } as ClientMsg;
  ok(JSON.stringify(onlyExtras), onlyExtras);
  // [lc130-c correction] a specialists-only team (roles: []) may carry models {lead} only (design a2);
  // any other model key is still refused, never silently dropped
  ok(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], models: { lead: "anthropic/m" } } }),
    { ...base, team: { roles: [], extras: ["my-template"], models: { lead: "anthropic/m" } } } as ClientMsg);
  bad(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], models: { backend: "anthropic/m" } } }));
  bad(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], models: { lead: "anthropic/m", backend: "anthropic/m" } } }));
  // old shapes unchanged
  ok(JSON.stringify({ ...base, team: { roles: ["backend"] } }), { ...base, team: { roles: ["backend"] } } as ClientMsg);
  // no empty roles without extras
  bad(JSON.stringify({ ...base, team: { roles: [] } }));
  bad(JSON.stringify({ ...base, team: { roles: [], extras: [] } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: [] } }));
  // extras strict shape
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: "backend-developer" } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: ["Bad Id"] } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: ["backend-developer", "backend-developer"] } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: ["x".repeat(41)] } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: [1] } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: ["a"], extra: ["b"] } }));
  // total members (table roles + extras) capped at 24
  bad(JSON.stringify({ ...base, team: { roles: Array.from({ length: 16 }, (_, i) => `r${i}`), extras: Array.from({ length: 9 }, (_, i) => `t${i}`) } }));
  const maxTeam: ClientMsg = { ...base, team: { roles: Array.from({ length: 16 }, (_, i) => `r${i}`), extras: Array.from({ length: 8 }, (_, i) => `t${i}`) } } as ClientMsg;
  ok(JSON.stringify(maxTeam), maxTeam);
  const onlyMax: ClientMsg = { ...base, team: { roles: [], extras: Array.from({ length: 24 }, (_, i) => `t${i}`) } } as ClientMsg;
  ok(JSON.stringify(onlyMax), onlyMax);
  bad(JSON.stringify({ ...base, team: { roles: [], extras: Array.from({ length: 25 }, (_, i) => `t${i}`) } }));
  bad(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], models: {} } }));
  // container + extras parses (the server reports/refuses the extras per container rule)
  ok(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"] }, container: true }), { ...base, team: { roles: [], extras: ["my-template"] }, container: true } as ClientMsg);
});

test("[lc94-p20] parseClientMsg: team.extraModel is a model id, allowed only with non-empty extras", () => {
  const base = { t: "session.new", name: "shop", cwd: "/shop" };
  const withExtras: ClientMsg = { ...base, team: { roles: ["backend"], extras: ["backend-developer"], extraModel: "anthropic/m" } } as ClientMsg;
  ok(JSON.stringify({ ...base, team: { roles: ["backend"], extras: ["backend-developer"], extraModel: "anthropic/m" } }), withExtras);
  const onlyExtras: ClientMsg = { ...base, team: { roles: [], extras: ["my-template"], extraModel: "ollama-cloud/glm-5.3" } } as ClientMsg;
  ok(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], extraModel: "ollama-cloud/glm-5.3" } }), onlyExtras);
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extraModel: "anthropic/m" } }));
  bad(JSON.stringify({ ...base, team: { roles: ["backend"], extras: [], extraModel: "anthropic/m" } }));
  bad(JSON.stringify({ ...base, team: { roles: [], extraModel: "anthropic/m" } }));
  for (const extraModel of ["", null, 1, "bad model", "x".repeat(102)]) {
    bad(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], extraModel } }));
  }
  bad(JSON.stringify({ ...base, team: { roles: [], extras: ["my-template"], extraModel: "anthropic/m", extra: 1 } }));
});

test("[w99197bf0-b1] parseClientMsg: setup.* messages round-trip and stay strict", () => {
  const hash = "ab".repeat(32);
  const model = "anthropic/claude-opus-4-6";
  const rows: ClientMsg[] = [
    { t: "setup.get" },
    { t: "setup.save", rev: 2, step: 3, features: ["core", "origin"], answers: { port: 8787, "origin.url": "https://a.example.org" } },
    { t: "setup.check" },
    { t: "setup.plan" },
    { t: "setup.apply", plan: hash, consent: ["containers"] },
    { t: "setup.fix", id: "install-pi", confirm: true },
    { t: "setup.fix", id: "permissions", index: 0, confirm: true },
    { t: "setup.job" },
    { t: "setup.auth", providers: ["anthropic", "claude-bridge"] },
    { t: "setup.test", model, confirm: true },
    { t: "setup.finish", deleteSessions: true },
  ];
  for (const m of rows) ok(JSON.stringify(m), m);
  bad('{"t":"setup.get","x":1}');
  bad('{"t":"setup.test","model":"anthropic/m"}');
  bad('{"t":"setup.fix","id":"install-pi","confirm":false}');
  bad('{"t":"setup.save","rev":1,"step":3,"features":[],"answers":{"token":"x"}}');
  bad('{"t":"setup.apply","plan":"abc","consent":[]}');
  bad('{"t":"setup.nope"}');
  // the ServerMsg union accepts every setup answer
  const answers: ServerMsg[] = [
    { t: "setup.state", draft: null, installed: [] },
    { t: "setup.check", items: [{ id: "x", state: "ok", text: "ok" }] },
    { t: "setup.plan", plan: { hash, restart: false, steps: [], config: [], consents: [], dropped: [] } },
    { t: "setup.job", job: null },
    { t: "setup.auth", providers: [] },
    { t: "setup.test", model, result: "failed" },
    { t: "setup.error", code: "failed" },
  ];
  assert.deepEqual(answers.map((a) => a.t), ["setup.state", "setup.check", "setup.plan", "setup.job", "setup.auth", "setup.test", "setup.error"]);
});
