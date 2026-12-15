// [lc35] T18 rows: the containers ws surface. The parse rows fail on old code (no
// containers.status in the ClientMsg); the ws rows use the http-fixture with a fake
// Containers object. The failInFlight contract: every error answer carries ref 'containers'.
import test from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg } from "../shared/protocol.ts";
import { start, wsOpen, type Frame } from "./http-fixture.ts";
import type { Containers } from "./containers.ts";
import type { ContainersStatus } from "../shared/containers.ts";

const fakeContainers = (s: Partial<ContainersStatus> = {}, onChange?: (cb: () => void) => () => void): Containers => ({
  runtime: {
    mode: () => "host",
    adopt: () => {},
    list: () => [], begin: async () => { throw new Error("off"); }, stopped: async () => {}, remove: async () => {}, forget: async () => {},
    reachOf: () => undefined, stopUnit: async () => {},
  } as never,
  modes: { state: () => "ok", get: () => undefined, set: () => "ok", remove: () => "ok", names: () => [], reload: () => {} } as never,
  status: async () => ({ enabled: true, ok: true, containerSessions: ["sess-ctr"], ...s }),
  reachOf: () => undefined,
  reconcile: async () => {},
  close: async () => {},
  onChange: onChange ?? (() => () => {}),
});

test("T18 parse rows: containers.status strict; session.new container ONLY the literal true; a solo new is byte-identical (GUARD)", () => {
  assert.deepEqual(parseClientMsg('{"t":"containers.status"}'), { t: "containers.status" });
  assert.equal(parseClientMsg('{"t":"containers.status","x":1}'), undefined, "an extra key refuses");
  assert.deepEqual(parseClientMsg('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev","container":true}'), { t: "session.new", name: "webui-test-1", cwd: "/home/u/dev", container: true }, "container:true kept");
  for (const bad of ["false", '"true"', "1", "null"]) {
    assert.equal(parseClientMsg(`{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev","container":${bad}}`), undefined, `container:${bad} refuses the WHOLE message`);
  }
  assert.deepEqual(parseClientMsg('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev"}'), { t: "session.new", name: "webui-test-1", cwd: "/home/u/dev" }, "the GUARD: a solo new without the key is byte-identical to today's parse");
  // container:true AND team -> parsed ([lc40] T6] the lifecycle runs the team IN the container)
  const m = parseClientMsg('{"t":"session.new","name":"webui-test-1","cwd":"/home/u/dev","container":true,"team":{"roles":["backend"]}}'); // [lc51 t4b] "lead" is the reserved override key, never a role
  assert.ok(m !== undefined && m.t === "session.new" && (m as { container?: true }).container === true && (m as { team?: unknown }).team !== undefined);
});

test("T18 ws: no containers configured -> why off; with a fake Containers -> its status; the 4/s limiter answers ref 'containers'", async () => {
  // no containers: the off answer
  {
    const f = await start();
    const c = await wsOpen(f);
    c.send({ t: "containers.status" });
    const off = await c.waitFor((x: Frame) => x.t === "containers");
    assert.deepEqual(off, { t: "containers", status: { enabled: false, ok: false, why: "off", containerSessions: [] } });
  }
  // with a fake Containers
  {
    const f = await start({ containers: fakeContainers() });
    const c = await wsOpen(f);
    c.send({ t: "containers.status" });
    const got = await c.waitFor((x: Frame) => x.t === "containers");
    assert.deepEqual(got, { t: "containers", status: { enabled: true, ok: true, containerSessions: ["sess-ctr"] } });
  }
  // the limiter: 5 asks in one second -> 4 answers + one error limit ref 'containers'
  {
    const f = await start({ containers: fakeContainers() });
    const c = await wsOpen(f);
    for (let i = 0; i < 5; i++) c.send({ t: "containers.status" });
    await c.waitFor((x: Frame) => x.t === "error");
    assert.equal(c.frames.filter((m: Frame) => m.t === "containers").length, 4, "4 answers per window");
    assert.deepEqual(c.frames.filter((m: Frame) => m.t === "error"), [{ t: "error", code: "limit", ref: "containers" }], "the limiter's ref is containers (the failInFlight contract)");
  }
});

test("T17-fix4 G2: a mode change PUSHES the containers status to every open connection (no ask); a delete pushes the smaller list; an unauthenticated socket gets nothing", { timeout: 20000 }, async () => {
  const { wsReject } = await import("./http-fixture.ts");
  const cbs: Array<() => void> = [];
  let live: string[] = ["sess-ctr"];
  const fc: Containers = {
    ...fakeContainers(),
    status: async () => ({ enabled: true, ok: true, containerSessions: live }),
    onChange: (cb: () => void) => { cbs.push(cb); return () => {}; },
  };
  const f = await start({ containers: fc });
  const c1 = await wsOpen(f);
  const c2 = await wsOpen(f);
  const isPush = (m: Frame): boolean => m.t === "containers";
  // a NEW container session: the push reaches BOTH open connections, no ask
  live = ["sess-ctr", "sess-2"];
  for (const cb of [...cbs]) cb();
  const p1 = await c1.waitFor(isPush, "the push on connection 1");
  const p2 = await c2.waitFor(isPush, "the push on connection 2");
  assert.deepEqual((p1 as { status: ContainersStatus }).status.containerSessions, ["sess-ctr", "sess-2"], "the new session list");
  assert.deepEqual((p2 as { status: ContainersStatus }).status.containerSessions, ["sess-ctr", "sess-2"], "the SAME push on connection 2");
  // a DELETE: the smaller list is pushed (the bursts coalesce to <= 1/s; the row waits)
  live = ["sess-ctr"];
  for (const cb of [...cbs]) cb();
  const d1 = await c1.waitFor((m: Frame) => m.t === "containers" && (m as { status: ContainersStatus }).status.containerSessions.length === 1, "the smaller list on connection 1");
  const d2 = await c2.waitFor((m: Frame) => m.t === "containers" && (m as { status: ContainersStatus }).status.containerSessions.length === 1, "the smaller list on connection 2");
  assert.deepEqual((d1 as { status: ContainersStatus }).status.containerSessions, ["sess-ctr"], "the delete");
  assert.deepEqual((d2 as { status: ContainersStatus }).status.containerSessions, ["sess-ctr"], "the delete on connection 2");
  // an UNAUTHENTICATED socket never opens (the upgrade is refused): it can get nothing
  const rej = await wsReject(f);
  assert.ok(rej.status === 401 || rej.status === 403, `the unauthenticated upgrade is refused (${rej.status})`);
  // a connection that closes is never pushed again
  c1.ws.terminate();
  live = ["sess-ctr", "sess-3"];
  for (const cb of [...cbs]) cb();
  await c2.waitFor((m: Frame) => m.t === "containers" && (m as { status: ContainersStatus }).status.containerSessions.length === 2, "connection 2 still gets the push");
});
