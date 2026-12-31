// [w114e39fb-f2f] Release from the deliverable view of outside work (design 10): which request, which files, what is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { all, ev, mount, text } = await import("../setup/uiharness.ts");
const { connection } = await import("../store.ts");
const { agentsIo, receiveAgents, resetAgents } = await import("./agentsclient.ts");
const { previewOf } = await import("./agentslogic.ts");
const { ReleaseBox } = await import("./ReleaseBox.tsx");

const INT = "int_bbbbbbbbbbbbbbbbbbbbbb", SES = "ses_cccccccccccccccccccccc", REQ = "req_aaaaaaaaaaaaaaaaaaaaaa", ART = "art_aaaaaaaaaaaaaaaaaaaaaa";
const at = 1_800_000_000_000;
const ROOT = "1a2b3c4d", REWORK = "5e6f7a8b";
const file = (over: object = {}) => ({ assignment: ROOT, version: 2, index: 0, hash: "b".repeat(64), name: "report.md", size: 20, ...over });
const view = (over: object = {}) => ({
  t: "agents.request", id: REQ, rev: 2, integration: INT, label: "My assistant", sid: SES, session: "shop", state: "completed",
  createdAt: at, updatedAt: at, expiresAt: null, requiredAction: "owner_release", delivery: null, assignment: ROOT,
  content: { title: "t", brief: "b", expectedOutcome: "", priority: "normal", review: false }, reviewers: [], actions: ["release"],
  files: [file(), file({ index: 1, assignment: REWORK, name: "notes.md", size: 5 }), file({ version: 1, name: "old.md" })], releases: [], ...over,
});
const row = (over: object = {}) => ({ id: REQ, rev: 2, integration: INT, label: "My assistant", sid: SES, session: "shop", state: "completed", createdAt: at, updatedAt: at, expiresAt: null, requiredAction: "owner_release", assignment: ROOT, released: 0, ...over });
const state = (requests: object[] = [row()]) => ({ t: "agents.state", on: true, proxy: { usable: false, why: "loopback" }, limits: { openAll: 20, openNow: 0, perDayAll: 100, dayNow: 0 }, integrations: [], sessions: [], requests, audit: [] });

const sent: any[] = [];
agentsIo.send = (m) => { sent.push(m); return true; };
const PROPS = { session: "shop", root: ROOT, ids: [ROOT, REWORK], rev: 2, files: [{ name: "report.md", size: 20, sha: "b".repeat(64) }, { name: "notes.md", size: 5, sha: "b".repeat(64) }] };
const SOME = /Some files of this version cannot be released here\./;
const box = (props: object = {}) => { resetAgents(); sent.length = 0; connection.set("up"); const ui = mount(ReleaseBox, { ...PROPS, ...props }); ui.tree(); return ui; };
const ticks = (ui: ReturnType<typeof box>) => all(ui.tree()).filter((n) => n.type === "input" && n.props.type === "checkbox");
const byId = (ui: ReturnType<typeof box>, id: string) => ui.find((n) => n.props["data-testid"] === id);
const open = (v: object = view(), props: object = {}) => { const ui = box(props); receiveAgents(state()); ui.tree(); receiveAgents(v); ui.tree(); return ui; };

test("finds the request by the assignment in the list and names the assistant on the button", () => {
  const ui = box();
  assert.deepEqual(sent, [{ t: "agents.sub" }]);
  assert.equal(ui.text(), "");
  receiveAgents(state()); ui.tree(); ui.tree();
  assert.deepEqual(sent.slice(1), [{ t: "agents.request", id: REQ }]);
  receiveAgents(view());
  assert.match(ui.text(), /Release to My assistant/);
  assert.equal(ticks(ui).length, 2, "the files of the shown version only");
  assert.doesNotMatch(ui.text(), /old\.md/);
});

test("ordinary work shows nothing and asks for no request", () => {
  for (const requests of [[], [row({ assignment: "99999999" })], [row({ session: "docs" })]]) {
    const ui = box();
    receiveAgents(state(requests)); ui.tree();
    assert.equal(ui.text(), "");
    assert.deepEqual(sent, [{ t: "agents.sub" }]);
  }
});

test("releases the ticked files by assignment, version, index and hash", () => {
  const ui = open();
  ticks(ui)[1]!.props.onChange({ target: { checked: true } }); ui.tree();
  byId(ui, "agents-release")!.props.onClick(ev()); ui.tree();
  const m = sent.at(-1);
  assert.deepEqual({ ...m, op: "x" }, { t: "agents.release", op: "x", id: REQ, rev: 2, files: [{ assignment: REWORK, version: 2, index: 1, hash: "b".repeat(64) }] });
  receiveAgents({ t: "agents.result", ok: true, op: m.op });
  assert.match(ui.text(), /Done\./);
  assert.equal(sent.at(-1).t, "agents.request");
});

test("only the previewed content: the same version, index, name and size with another hash has no tick box", () => {
  const ui = open(view({ files: [file({ hash: "c".repeat(64) }), file({ index: 1, assignment: "99999999", name: "notes.md", size: 5 })] }));
  assert.equal(ticks(ui).length, 0);
  assert.equal(byId(ui, "agents-release"), undefined);
  assert.match(ui.text(), SOME, "and it is said, not hidden");
});

test("a shown file that is neither offered nor released is said", () => {
  const released = { artifactId: ART, assignment: ROOT, version: 2, index: 1, hash: "b".repeat(64), name: "notes.md", size: 5, mediaType: "text/markdown", releasedAt: at };
  const one = open(view({ files: [file()] }));
  assert.equal(ticks(one).length, 1);
  assert.match(one.text(), SOME);
  assert.doesNotMatch(open().text(), SOME, "all offered");
  assert.doesNotMatch(open(view({ files: [file()], releases: [released] })).text(), SOME, "the other one is out");
  assert.match(open(view({ files: [file()], releases: [{ ...released, withdrawnAt: at }] })).text(), SOME, "withdrawn and not offered again");
  assert.doesNotMatch(open(view({ actions: [], files: [] })).text(), SOME, "nothing can be released at all");
});

test("a released file of this version has Withdraw", () => {
  const released = { artifactId: ART, assignment: ROOT, version: 2, index: 0, hash: "b".repeat(64), name: "report.md", size: 20, mediaType: "text/markdown", releasedAt: at };
  const ui = open(view({ actions: [], releases: [released, { ...released, artifactId: "art_bbbbbbbbbbbbbbbbbbbbbb", version: 1, hash: "c".repeat(64), name: "old.md" }] }));
  assert.equal(ticks(ui).length, 0);
  assert.doesNotMatch(ui.text(), /old\.md/);
  byId(ui, `agents-withdraw-${ART}`)!.props.onClick(ev());
  assert.deepEqual({ ...sent.at(-1), op: "x" }, { t: "agents.unrelease", op: "x", id: REQ, artifact: ART });
});

const out = (over: object = {}) => ({ artifactId: ART, assignment: ROOT, version: 2, index: 0, hash: "b".repeat(64), name: "report.md", size: 20, mediaType: "text/markdown", releasedAt: at, ...over });

test("a release whose place moved keeps its Withdraw under the preview of its bytes, and is not offered again", () => {
  const ui = open(view({ files: [file()], releases: [out({ version: 1, index: 3 })] }));
  assert.ok(byId(ui, `agents-withdraw-${ART}`));
  assert.equal(ticks(ui).length, 0);
  assert.match(ui.text(), /report\.md version 2 /, "the version it is in now");
});

test("a release of other bytes at the shown version and index is another file", () => {
  const ui = open(view({ files: [file()], releases: [out({ hash: "c".repeat(64) })] }));
  assert.equal(byId(ui, `agents-withdraw-${ART}`), undefined);
  assert.equal(ticks(ui).length, 1, "the previewed content is not out");
});

test("a release of equal bytes under a name the version does not hold is not listed here", () => {
  const releases = [out({ artifactId: ART, version: 1, name: "old.md" })];
  const ui = open(view({ files: [file()], releases }), { files: [{ name: "report.md", size: 20, sha: "b".repeat(64) }] });
  assert.equal(byId(ui, `agents-withdraw-${ART}`), undefined);
  assert.doesNotMatch(ui.text(), /old\.md/);
  assert.equal(ticks(ui).length, 1);
});

test("a previewed file is released only under its own name: else it is said", () => {
  const ui = open(view({ files: [file()], releases: [out({ name: "old.md" })] }));
  assert.match(ui.text(), SOME, "notes.md is neither offered nor released");
});

test("equal bytes under another name are another file: it keeps its tick box", () => {
  const ui = open(view({ releases: [out()] })); // report.md and notes.md have the same hash
  assert.equal(ticks(ui).length, 1);
  assert.match(all(ui.tree()).filter((n) => n.type === "span").map((n) => text(n)).join("|"), /notes\.md/);
});

test("the id from the request page's link serves a request past the list; a view of other work is not used", () => {
  const ui = box({ req: REQ });
  assert.deepEqual(sent.at(-1), { t: "agents.request", id: REQ });
  receiveAgents(view());
  assert.match(ui.text(), /Release to My assistant/);
  receiveAgents(view({ assignment: "99999999" }));
  assert.equal(ui.text(), "");
  receiveAgents(view({ session: "docs" }));
  assert.equal(ui.text(), "");
});

test("a refused request is said and can be tried again", () => {
  const ui = box();
  receiveAgents(state()); ui.tree();
  receiveAgents({ t: "agents.result", ok: false, code: "failed", id: REQ });
  assert.match(ui.text(), /Relay could not do this/);
  sent.length = 0;
  byId(ui, "agents-retry")!.props.onClick(ev());
  assert.deepEqual(sent, [{ t: "agents.request", id: REQ }]);
});

test("the link's version, file and request are read strictly and leave the list's filters alone", () => {
  assert.deepEqual(previewOf(`v=2&f=1&req=${REQ}`), { rev: 2, file: 1, req: REQ });
  assert.deepEqual(previewOf(`state=ready&v=3`), { rev: 3, query: "state=ready" });
  assert.deepEqual(previewOf("state=ready&q=a%20b"), { query: "state=ready&q=a%20b" });
  assert.deepEqual(previewOf("v=0&f=-1&req=req_x"), {});
  assert.deepEqual(previewOf(undefined), {});
  const route = readFileSync(new URL("../work/DeliverableRoute.tsx", import.meta.url), "utf8");
  assert.match(route, /<ReleaseBox [^\n]*session=\{session\} root=\{root\}[^\n]*rev=\{view\.rev\} files=\{data\.revisions\.find\(\(r\) => r\.rev === view\.rev\)!\.files\}/, "with the hashes of the shown version");
});

test("Back from a linked preview goes to the request; the crumb still goes to the list", () => {
  const route = readFileSync(new URL("../work/DeliverableRoute.tsx", import.meta.url), "utf8");
  assert.match(route, /href=\{from\.req === undefined \? list : `\$\{agentsHref\}\/\$\{from\.req\}`\} data-testid="deliverable-back"/);
  assert.match(route, /\{ label: "Deliverables", href: list \}/);
});
