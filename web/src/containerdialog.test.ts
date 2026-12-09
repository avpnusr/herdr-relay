import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ClientMsg } from "../../src/shared/protocol.ts";
import { colorLiterals, stripComments } from "./colortest.ts";
import { resetOnLogout, sendNewSession, setTransport } from "./store.ts";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const dialog = read("NewSessionDialog.tsx");
const shell = read("Shell.tsx");
const sidebar = read("Sidebar.tsx");
const reply = read("ReplyDialog.tsx");
const rawCss = read("app.css");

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

test("dialog source: the checkbox is INSIDE a label (tap-size class), a text node, test ids, no style=; it is offered only through containerChoice and disabled in Team mode", () => {
  assert.match(dialog, /<label class="container-choice" data-testid="new-container-row">\s*<input type="checkbox" data-testid="new-container" checked=\{wantContainer\} disabled=\{choice\.disabled\} aria-describedby=\{choice\.text !== undefined \? "container-hint" : undefined\} onChange=\{\(e\) => setContainer\(\(e\.target as HTMLInputElement\)\.checked\)\} \/> Run in a container\s*<\/label>/);
  assert.match(dialog, /const choice = containerChoice\(cstatus, team\);/, "picked roles (Team) disable the box");
  assert.match(dialog, /\{choice\.show && \(/);
  assert.match(dialog, /\{choice\.text !== undefined && <p class="hint container-hint" id="container-hint" data-testid="container-hint">\{choice\.text\}<\/p>\}/, "the hint is a text node from the fixed table");
  assert.doesNotMatch(dialog, /\sstyle=|dangerouslySetInnerHTML|innerHTML/);
});

test("dialog source: the status is requested on mount; the submit passes the literal true ONLY when ticked, offered and enabled; without the tick onSubmit is called exactly as before", () => {
  assert.match(dialog, /requestContainersStatus\(\);/);
  assert.match(dialog, /const wantContainer = containerFlag\(container, cstatus, roles\) === true;/, "the one shared rule");
  assert.match(dialog, /\(c === true \? onSubmit\(n, d, r, true\) : onSubmit\(n, d, r\)\) === false/);
  assert.match(dialog, /else send\(name, dir, undefined, wantContainer \? true : undefined\);/);
  assert.match(dialog, /send\(r\.name, r\.cwd, r\.roles, submitted!\.container\);/, "the resolved-path resend keeps the choice");
  assert.match(dialog, /onSubmit\(name: string, cwd: string, roles\?: string\[\], container\?: true\)/);
});

test("dialog source: a failed container start shows the fixed WHY text (a text node); a team refusal keeps its own table; the generic code text is the fallback", () => {
  assert.match(dialog, /\{\(entry\?\.container === true \? containerRefusalText\(entry\.why\) : teamRefusalText\(entry\?\.why\)\) \?\? codeText\(entry\?\.code\)\}/);
});

test("the option is unreachable without the proxy: Shell sends container:true only when containerChoice says show AND not disabled, and asks for the status on every (re)connect", () => {
  assert.match(shell, /onSubmit=\{\(n, d, r, c\) => sendNewSession\(n, d, r, containerFlag\(c === true, cstatus, r\)\)\}/, "Shell calls the one rule");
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
