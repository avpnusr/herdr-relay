// w114e39fb-b6af: public state/requiredAction/updatedAt table (design 4.1, A11, A31).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { RequestState } from "../../shared/agentapi.ts";
import {
  iso, requiredActionOf, requestStatusView, stateOf, updatedAtOf,
  type RequestWorkFacts,
} from "./views.ts";
import type { StoredRequestRecord } from "./store.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const SID = `ses_${"A".repeat(22)}`;
const IID = `int_${"C".repeat(22)}`;
const RID = `req_${"B".repeat(22)}`;
const ART = `art_${"E".repeat(22)}`;

const base = (over: Partial<StoredRequestRecord> = {}): StoredRequestRecord => ({
  v: 1, id: RID, rev: 1, integration: IID, sid: SID, createdAt: NOW, expiresAt: NOW + 72 * HOUR,
  closedAt: null, key: "c".repeat(64), payload: "d".repeat(64), phase: "pending", outcome: null,
  approval: null, dispatchAt: null, delivery: null, cancel: null, releases: [], ...over,
});
const approval = { digest: "d".repeat(64), at: NOW, login: "a".repeat(8), assignment: "0123abcd", closeApproval: true, reviewer: null };
const release = {
  artifactId: ART, assignment: "0123abcd", version: 1, index: 0, sha256: "f".repeat(64), name: "report.md",
  size: 12, mediaType: "text/plain; charset=utf-8", releasedAt: NOW + 100,
};

test("[w114e39fb-b6af] state table: phase, delivery, cancel mark and work state give one public state and action", () => {
  type Row = {
    name: string;
    over: Partial<StoredRequestRecord>;
    work: RequestWorkFacts;
    state: RequestState;
    action: string | null;
    poll: number | null;
    expires: string | null;
  };
  const rows: Row[] = [
    { name: "pending", over: {}, work: {}, state: "pending_approval", action: "owner_approval", poll: 30, expires: iso(NOW + 72 * HOUR) },
    { name: "approved without facts", over: { phase: "approved", approval }, work: {}, state: "queued", action: null, poll: 30, expires: iso(NOW + 72 * HOUR) },
    { name: "approved queued", over: { phase: "approved", approval }, work: { state: "queued" }, state: "queued", action: null, poll: 30, expires: iso(NOW + 72 * HOUR) },
    { name: "dispatching queued", over: { phase: "dispatching", approval }, work: { state: "queued" }, state: "queued", action: null, poll: 30, expires: iso(NOW + 72 * HOUR) },
    { name: "dispatching working", over: { phase: "dispatching", approval }, work: { state: "working" }, state: "running", action: null, poll: 30, expires: null },
    { name: "dispatched delivered", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "delivered" }, state: "running", action: null, poll: 30, expires: null },
    { name: "dispatched open question", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "working", openQuestion: true }, state: "running", action: "owner_decision", poll: 30, expires: null },
    { name: "dispatched no result", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "no_result", recorded: true }, state: "running", action: "owner_attention", poll: 30, expires: null },
    { name: "dispatched open", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "open", recorded: true }, state: "running", action: null, poll: 30, expires: null },
    { name: "dispatched stopping", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "stopping", recorded: true }, state: "cancel_requested", action: null, poll: 30, expires: null },
    { name: "dispatched cancel mark", over: { phase: "dispatched", delivery: "typed", approval, cancel: { at: NOW, by: "client", effect: "stop_requested", stopped: "no" } }, work: { state: "working" }, state: "cancel_requested", action: null, poll: 30, expires: null },
    { name: "done wins over cancel mark", over: { phase: "dispatched", delivery: "typed", approval, cancel: { at: NOW, by: "client", effect: "stop_not_delivered", stopped: "no" } }, work: { state: "done" }, state: "completed", action: "owner_release", poll: 300, expires: null },
    { name: "dispatched in review", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "in_review", recorded: true }, state: "in_review", action: null, poll: 30, expires: null },
    { name: "dispatched ready for review", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "ready_for_review", recorded: true }, state: "in_review", action: "owner_review", poll: 30, expires: null },
    { name: "dispatched changes requested", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "changes_requested", recorded: true }, state: "in_review", action: "owner_review", poll: 30, expires: null },
    { name: "dispatched done", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "done" }, state: "completed", action: "owner_release", poll: 300, expires: null },
    { name: "dispatched cancelled", over: { phase: "dispatched", delivery: "typed", approval }, work: { state: "cancelled" }, state: "cancelled", action: null, poll: null, expires: null },
    { name: "approved dropped has not cancelled", over: { phase: "approved", approval }, work: { state: "cancelled" }, state: "queued", action: null, poll: 30, expires: iso(NOW + 72 * HOUR) },
    { name: "dispatching dropped has not cancelled", over: { phase: "dispatching", approval }, work: { state: "cancelled" }, state: "queued", action: null, poll: 30, expires: iso(NOW + 72 * HOUR) },
    { name: "approved with a cancel mark is cancelled", over: { phase: "approved", approval, cancel: { at: NOW, by: "client", effect: "stop_requested", stopped: "no" } }, work: { state: "cancelled" }, state: "cancelled", action: null, poll: null, expires: null },
    { name: "unconfirmed without facts", over: { phase: "dispatched", delivery: "unconfirmed", approval }, work: { state: "working", recorded: false }, state: "needs_inspection", action: "owner_attention", poll: 30, expires: null },
    { name: "unconfirmed owner-closed is cancelled", over: { phase: "dispatched", delivery: "unconfirmed", approval }, work: { state: "cancelled", recorded: false }, state: "cancelled", action: null, poll: null, expires: null },
    { name: "unconfirmed with recorded facts", over: { phase: "dispatched", delivery: "unconfirmed", approval }, work: { state: "working", recorded: true }, state: "running", action: null, poll: 30, expires: null },
    { name: "unconfirmed but done", over: { phase: "dispatched", delivery: "unconfirmed", approval }, work: { state: "done" }, state: "completed", action: "owner_release", poll: 300, expires: null },
    { name: "held", over: { phase: "held", delivery: "unconfirmed" }, work: {}, state: "needs_inspection", action: "owner_attention", poll: 30, expires: null },
    { name: "rejected", over: { phase: "closed", outcome: "rejected", closedAt: NOW + 1 }, work: {}, state: "rejected", action: null, poll: null, expires: null },
    { name: "expired", over: { phase: "closed", outcome: "expired", closedAt: NOW + 1 }, work: {}, state: "expired", action: null, poll: null, expires: null },
    { name: "failed", over: { phase: "closed", outcome: "failed", closedAt: NOW + 1 }, work: {}, state: "failed", action: null, poll: null, expires: null },
    { name: "closed completed", over: { phase: "closed", outcome: "completed", closedAt: NOW + 1 }, work: {}, state: "completed", action: "owner_release", poll: 300, expires: null },
    { name: "closed cancelled", over: { phase: "closed", outcome: "cancelled", closedAt: NOW + 1 }, work: {}, state: "cancelled", action: null, poll: null, expires: null },
  ];
  for (const row of rows) {
    const rec = base(row.over);
    assert.equal(stateOf(rec, row.work), row.state, row.name);
    const view = requestStatusView(rec, row.work, true);
    assert.equal(view.state, row.state, row.name);
    assert.equal(view.requiredAction, row.action, row.name);
    assert.equal(view.pollAfterSeconds, row.poll, row.name);
    assert.equal(view.expiresAt, row.expires, row.name);
    assert.equal(view.terminal, ["completed", "cancelled", "rejected", "expired", "failed"].includes(row.state), row.name);
    assert.equal(requiredActionOf(row.state, row.work, false), row.action, row.name);
  }

  // an active release removes owner_release; a withdrawn release is not shown
  const done = base({ phase: "closed", outcome: "completed", closedAt: NOW + 1, releases: [release] });
  const withResult = requestStatusView(done, {}, true);
  assert.equal(withResult.requiredAction, null);
  assert.equal(withResult.pollAfterSeconds, null);
  assert.equal(withResult.results.length, 1);
  const withdrawn = requestStatusView(base({
    phase: "closed", outcome: "completed", closedAt: NOW + 1,
    releases: [{ ...release, withdrawnAt: NOW + 200 }],
  }), {}, true);
  assert.equal(withdrawn.requiredAction, "owner_release");
  assert.equal(withdrawn.pollAfterSeconds, 300);
  assert.deepEqual(withdrawn.results, []);
});

test("[w114e39fb-b10] nothing to release: nothing is required, but a finished request is still polled", () => {
  const done = base({ phase: "closed", outcome: "completed", closedAt: NOW + 1 });
  const view = requestStatusView(done, {}, true, false);
  assert.equal(view.requiredAction, null);
  assert.equal(view.pollAfterSeconds, 300, "files can still be handed in and released");
  assert.equal(requestStatusView(done, {}, true).requiredAction, "owner_release");
});

test("[w114e39fb-b6af] updatedAt includes a withdrawn release and the work facts time", () => {
  const rec = base({
    phase: "closed", outcome: "completed", closedAt: NOW + 50,
    releases: [{ ...release, releasedAt: NOW + 100, withdrawnAt: NOW + 500 }],
  });
  assert.equal(updatedAtOf(rec), NOW + 500);
  assert.equal(requestStatusView(rec, { updatedAt: NOW + 900 }, false).updatedAt, iso(NOW + 900));
  assert.equal(requestStatusView(rec, { updatedAt: NOW + 10 }, false).updatedAt, iso(NOW + 500));
  const noWithdraw = base({ releases: [{ ...release, releasedAt: NOW + 100 }] });
  assert.equal(updatedAtOf(noWithdraw), NOW + 100);
});
