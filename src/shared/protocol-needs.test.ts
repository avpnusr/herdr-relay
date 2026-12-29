// [lc130-c] Home's needs contract (design a6 section 2.1): needs.sub and the needs push.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg, type ClientMsg, type NeedsRow, type ServerMsg } from "./protocol.ts";

test("[lc130-c] needs.sub: strict, no fields", () => {
  const expected: ClientMsg = { t: "needs.sub" };
  assert.deepEqual(parseClientMsg('{"t":"needs.sub"}'), expected);
  for (const raw of ['{"t":"needs.sub","x":1}', '{"t":"needs.sub","session":"s"}', '{"t":"needs.sub","needs":true}']) {
    assert.equal(parseClientMsg(raw), undefined, raw);
  }
});

test("[lc130-c] NeedsRow and needs server message shapes carry no text; running is optional", () => {
  const rows: NeedsRow[] = [
    { session: "shop", state: "ok", asks: 1, results: 0 },
    { session: "docs", state: "ok", asks: 1, results: 2, askSince: 10, resultSince: 20, resultId: "result-1", lead: { name: "Milo", avatar: "a" }, more: true },
    { session: "plain", state: "unreadable", asks: 0, results: 0 },
    { session: "boxed", state: "container", asks: 0, results: 0, running: { title: "Fix the login form", member: "backend" } },
  ];
  const msg: ServerMsg = { t: "needs", sessions: rows };
  assert.equal(msg.t, "needs");
  assert.equal(rows[3]!.running!.title, "Fix the login form");
  assert.equal(rows[1]!.running, undefined);
});
