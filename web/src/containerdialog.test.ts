import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { colorLiterals, stripComments } from "./colortest.ts";
import { resetOnLogout, sendNewSession, setTransport } from "./store.ts";
import { cssSource } from "./csssource.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const dialog = read("NewSessionDialog.tsx");
const shell = read("Shell.tsx");
const sidebar = read("SessionList.tsx"); // the session rows (moved out of Sidebar.tsx, lc63 T1a-1)
const reply = read("ReplyDialog.tsx");
const rawCss = cssSource();

let sent: ClientMsg[];
beforeEach(() => { resetOnLogout(); sent = []; setTransport({ send: (m) => { sent.push(m); return true; } }); });
afterEach(() => resetOnLogout());

test("GUARD: a session.new without the container flag has NO `container` key (byte-identical to today's), Solo and Team alike; with the flag it carries the literal true", () => {
  sendNewSession("a", "/x");
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "a", cwd: "/x" });
  assert.ok(!("container" in (sent.at(-1) as object)));
  sendNewSession("b", "/x", undefined, undefined);
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "b", cwd: "/x" });
  sendNewSession("c", "/x", ["r1", "r2"]);
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "c", cwd: "/x", team: { roles: ["r1", "r2"] } });
  sendNewSession("d", "/x", undefined, true);
  assert.deepEqual(sent.at(-1), { t: "session.new", name: "d", cwd: "/x", container: true });
});

test("team + container reaches the wire: the literal carries team and container:true in the order protocol.ts parses; team only / container only / solo stay byte-identical", () => {
  const wire = (...a: Parameters<typeof sendNewSession>): string => { sendNewSession(...a); return JSON.stringify(sent.at(-1)); };
  assert.equal(wire("t1", "/x", ["r1", "r2"], true), '{"t":"session.new","name":"t1","cwd":"/x","team":{"roles":["r1","r2"]},"container":true}');
  assert.equal(wire("t2", "/x", ["r1", "r2"]), '{"t":"session.new","name":"t2","cwd":"/x","team":{"roles":["r1","r2"]}}');
  assert.equal(wire("t3", "/x", ["r1"], undefined), '{"t":"session.new","name":"t3","cwd":"/x","team":{"roles":["r1"]}}');
  assert.equal(wire("c1", "/x", undefined, true), '{"t":"session.new","name":"c1","cwd":"/x","container":true}');
  assert.equal(wire("c2", "/x", [], true), '{"t":"session.new","name":"c2","cwd":"/x","container":true}', "zero roles is a Solo start");
  assert.equal(wire("s1", "/x"), '{"t":"session.new","name":"s1","cwd":"/x"}');
});

test("dialog source: the checkbox is INSIDE a label (tap-size class), a text node, test ids, no style=; it is offered only through containerChoice and is NOT disabled in Team mode", () => {
  assert.match(dialog, /<label class="container-choice" data-testid="new-container-row">\s*<input type="checkbox" data-testid="new-container" checked=\{wantContainer\} aria-describedby=\{choice\.text !== undefined \? "container-hint" : undefined\} onChange=\{\(e\) => setContainer\(\(e\.target as HTMLInputElement\)\.checked\)\} \/> Run in a container\s*<\/label>/);
  assert.match(dialog, /const choice = containerChoice\(cstatus\);/, "no team parameter: picked roles do not disable the box");
  assert.doesNotMatch(dialog, /disabled=\{choice\./, "the box is never disabled");
  assert.match(dialog, /\{choice\.show && \(/);
  assert.match(dialog, /\{choice\.text !== undefined && <p class="hint container-hint" id="container-hint" data-testid="container-hint">\{choice\.text\}<\/p>\}/, "the hint is a text node from the fixed table");
  assert.doesNotMatch(dialog, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
});

test("dialog source [lc76 p2]: the form submit is the dialog's primary action", () => {
  assert.match(dialog, /<button type="submit" class="primary" data-testid="new-session-submit" disabled=\{!up \|\| \(teamOn && !team\)\}>\{team \? "Review team" : "Create session"\}<\/button>/);
});

test("dialog source: the status is requested on mount; the submit passes the literal true ONLY when ticked, offered and enabled; without the tick onSubmit is called exactly as before", () => {
  assert.match(dialog, /requestContainersStatus\(\);/);
  assert.match(dialog, /const wantContainer = containerFlag\(container, cstatus\) === true;/, "the one shared rule");
  assert.match(dialog, /\(one !== undefined \? onSubmit\(n, d, undefined, undefined, undefined, one\) : m !== undefined \? onSubmit\(n, d, r, c === true \? true : undefined, m\) : c === true \? onSubmit\(n, d, r, true\) : onSubmit\(n, d, r\)\) === false/, "without models the calls are today's, byte for byte");
  assert.match(dialog, /else send\(name, dir, undefined, wantContainer \? true : undefined, undefined, solo\);/);
  assert.match(dialog, /send\(r\.name, r\.cwd, r\.roles, submitted!\.container, r\.models, submitted!\.model, submitted!\.extras, submitted!\.extraModel\);/, "the resolved-path resend keeps the choice");
  assert.match(dialog, /onClick=\{\(\) => send\(name, dir, roles, wantContainer \? true : undefined, teamModels, undefined, chosen, extraModel\)\}>\{warn \? "Start anyway" : `Start \$\{view\.agents\} agents`\}/, "the team confirm start carries the container choice");
  assert.match(dialog, /onSubmit\(name: string, cwd: string, roles\?: string\[\], container\?: true, models\?: Record<string, string>, model\?: string, extras\?: string\[\], extraModel\?: string \| Record<string, string>\)/);
});

test("dialog source: the team confirm screen shows the fixed container sentence (a text node) ONLY for team && wantContainer && confirming; confirmView is untouched", () => {
  assert.match(dialog, /import \{ containerChoice, containerFlag, CONTAINER_MODEL_TEXT, containerRefusalText, containersStatus, requestContainersStatus, teamContainerConfirmText \} from "\.\/containers\.ts";/);
  assert.match(dialog, /\{team && wantContainer && confirming && <p data-testid="team-container-confirm">\{teamContainerConfirmText\(view\.agents\)\}<\/p>\}/);
  assert.match(dialog, /const view = confirming && team \? confirmView\(roles, teamModels, catalog \?\? \[\], meta\?\.lead, chosen, explicit \? undefined : picker\.extraModel, explicit \? plan : undefined\) : undefined;/);
});

test("dialog source: a failed container start shows the fixed WHY text (a text node); a team refusal keeps its own table; the generic code text is the fallback", () => {
  assert.match(dialog, /\{\(entry\?\.container === true \? \(containerRefusalText\(entry\.why\) \?\? \(entry\.why === "model" \? CONTAINER_MODEL_TEXT : teamRefusalText\(entry\.why\)\)\) : teamRefusalText\(entry\?\.why\)\) \?\? codeText\(entry\?\.code\)\}/, "a container team refused for a model never shows the generic or the single-model text");
});

test("the option is unreachable without the proxy: Shell sends container:true only when containerChoice says show AND not disabled, and asks for the status on every (re)connect", () => {
  assert.match(shell, /onSubmit=\{\(n, d, r, c, m, one, extras, extraModel\) => sendNewSession\(n, d, r, containerFlag\(c === true, cstatus\), m, one, extras, extraModel\)\}/, "Shell calls the one rule");
  assert.match(shell, /useEffect\(\(\) => \{ if \(conn === "up"\) requestContainersStatus\(\); \}, \[conn\]\);/);
  assert.match(shell, /const cstatus = useSignal\(containersStatus\);/);
});

test("sidebar source: a container session row carries the container tag (a text node, data-testid=container-tag) from isContainerSession; no style=", () => {
  assert.match(sidebar, /\{container && <span class="container-tag" data-testid="container-tag">container<\/span>\}/);
  assert.match(sidebar, /container=\{isContainerSession\(cstatus, s\.name\)\}/);
  assert.match(sidebar, /const cstatus = useSignal\(containersStatus\);/);
  assert.doesNotMatch(sidebar, /\sstyle=/);
});

test("reply dialog source: for a container session the Attach picture row and its status line are NOT rendered and the fixed WHY_TEXT.attach hint takes their place; the attach rows themselves are unchanged", () => {
  assert.match(reply, /\{inContainer && <p class="hint attach-unavailable" data-testid="attach-unavailable">\{WHY_TEXT\.attach\}<\/p>\}/);
  assert.match(reply, /const inContainer = isContainerSession\(useSignal\(containersStatus\), session\);/);
  assert.match(reply, /\{!inContainer && \(\s*<div class="attach-row">/);
  assert.match(reply, /\{!inContainer && att\.status !== undefined && <p class="hint attach-status"/);
  assert.match(reply, /data-testid="reply-send" disabled=\{v\.sendDisabled\}/, "GUARD: Send is untouched");
  assert.match(reply, /<span class="hint attach-note" id="attach-note" data-testid="attach-note">\{attachNote\(\)\}<\/span>/);
});

const start = rawCss.indexOf("/* container sessions");
const block = stripComments(rawCss.slice(start, rawCss.indexOf("/* end container sessions */")));
test("CSS: one block, tokens only (no colour literal), tap-size on the checkbox row, only .container-* selectors (plus the selected-row tweak), after every existing block", () => {
  assert.ok(start > 0 && rawCss.indexOf("/* container sessions", start + 1) === -1);
  assert.ok(start > rawCss.indexOf("/* end attach picture */"));
  const sels = [...block.matchAll(/(?:^|\n)([^{}\n]+)\s*{/g)].map((m) => m[1].trim());
  assert.ok(sels.length >= 4);
  for (const s of sels) assert.match(s, /^(?:\.container-|\.row\.selected \.container-tag)/, s);
  assert.deepEqual(colorLiterals(block), []);
  assert.match(block, /\.container-choice\s*{[^}]*min-height:\s*var\(--tap\)/);
  assert.doesNotMatch(block, /backdrop-filter|background-attachment/);
});

test("[lc51 T9a, lc90-t8] dialog source: a container sends NO models, gets no model button and shows ONE hint (a text node)", () => {
  assert.match(dialog, /const models = roles\.length > 0 && !wantContainer \? modelsToSend\(picker, catalog \?\? \[\]\) : undefined;/);
  assert.match(dialog, /const alone = teamOn \? undefined : soloPlan\(ctx, wantContainer \? undefined : soloModel\);/);
  assert.match(dialog, /const solo = !wantContainer && \(alone\?\.source === "choice" \|\| alone\?\.source === "relay"\) \? alone\.ref : undefined;/);
  assert.match(dialog, /onModel=\{wantContainer \? undefined : openPicker\}/);
  assert.match(dialog, /\{wantContainer && <p class="hint" data-testid="team-container-models-hint">\{CONTAINER_MODEL_TEXT\}<\/p>\}/);
  assert.doesNotMatch(dialog, /\sstyle=/);
});
