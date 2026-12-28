// [lc41] T4: the origin rows. same-host keeps the loopback bind; other-machine needs the
// lan-bind consent (the risk first); invalid origins re-ask; pushSubject validated like
// the app's rule; cookieSecure true.
import { test } from "node:test";
import assert from "node:assert/strict";
import { feature, LAN_BIND_RISK } from "./origin.ts";
import { mkCtx } from "../testkit.ts";
import { scriptedPrompt, ConsentRefused } from "../prompt.ts";

test("same-host keeps loopback (no host/allowExternalBind in the patch)", async () => {
  const { ctx } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host", "origin.pushSubject": "" } });
  const steps = await feature.plan(ctx.answers, ctx);
  assert.equal(steps.length, 1);
  const patch = (steps[0] as Extract<import("../types.ts").Step, { kind: "config" }>).patch;
  assert.deepEqual(patch.set, { cookieSecure: true }, "no host, no allowExternalBind");
  assert.deepEqual(patch.append, { allowedOrigins: ["https://a.example.org"] });
});

test("other-machine needs lan-bind consent: the risk first, --yes without the token = exit 2 upstream", async () => {
  const { ctx } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "other-machine", "origin.host": "10.1.2.3" } });
  const steps = await feature.plan(ctx.answers, ctx);
  assert.deepEqual((steps[0] as Extract<import("../types.ts").Step, { kind: "config" }>).patch.set, { cookieSecure: true, host: "10.1.2.3", allowExternalBind: true }, "host + allowExternalBind ONLY on that answer");
  // the consent question
  const found = feature.questions(ctx).find((x) => x.id === "origin.host");
  assert.ok(found !== undefined, "the host question exists");
  const q: import("../types.ts").Question = found;
  assert.equal(q.consent, "lan-bind");
  assert.equal(q.risk, LAN_BIND_RISK);
  const io = ctx.io;
  const p = scriptedPrompt({ "origin.host": "10.1.2.3" }, new Set(), io);
  const errCount = (io as unknown as { err: string[] }).err !== undefined ? -1 : 0;
  await assert.rejects(p.ask(q), (e): boolean => {
    assert.ok(e instanceof ConsentRefused);
    assert.equal((e as ConsentRefused).token, "lan-bind");
    return true;
  }, "ConsentRefused");
  void errCount;
  // and with the token held the answer passes
  const ok = scriptedPrompt({ "origin.host": "10.1.2.3" }, new Set(["lan-bind"]), ctx.io);
  assert.equal(await ok.ask(q!), "10.1.2.3");
  // other-machine with NO host: the plan refuses (the interactive prompt re-asks; --yes needs the answers file)
  const { ctx: nohost } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "other-machine", "origin.host": "" } });
  await assert.rejects(feature.plan(nohost.answers, nohost), /origin\.host/, "the host is required");
});

test("invalid origin (http://, path, trailing slash) re-asks", async () => {
  const qs = feature.questions(mkCtx().ctx);
  const urlQ = qs.find((q) => q.id === "origin.url")!;
  for (const bad of ["http://a.example.org", "https://a.example.org/x", "https://a.example.org/", "ftp://x", "plain text"]) {
    const why = urlQ.validate(bad);
    assert.ok(typeof why === "string" && why.length > 0, `${bad} is refused with a text (the prompt re-asks)`);
  }
  assert.equal(urlQ.validate("https://a.example.org"), undefined, "the good one passes");
});

test("pushSubject validated like validPushSubject", () => {
  const qs = feature.questions(mkCtx().ctx);
  const pushQ = qs.find((q) => q.id === "origin.pushSubject")!;
  assert.equal(pushQ.validate(""), undefined, "Enter skips");
  assert.equal(pushQ.validate("https://push.example.org"), undefined);
  assert.equal(pushQ.validate("mailto:a@example.org"), undefined);
  assert.ok(typeof pushQ.validate("not a subject") === "string", "garbage refused");
  assert.ok(typeof pushQ.validate("http://plain.example.org") === "string", "the app's own rule (no plain http) refuses");
});

test("cookieSecure true and no proxy is installed", async () => {
  const { ctx, log } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host" } });
  const steps = await feature.plan(ctx.answers, ctx);
  const cfg = steps[0] as Extract<import("../types.ts").Step, { kind: "config" }> | undefined;
  assert.ok(cfg !== undefined);
  assert.equal(cfg?.patch.set?.cookieSecure, true);
  assert.ok(log.err.some((l) => l.includes("TLS proxy")), "the guidance text printed");
  assert.ok(steps.every((s) => s.kind === "config"), "origin installs NO proxy, only the config");
});

test("[b4-r 2/5b] same-host resets a non-loopback host and allowExternalBind; a changed address replaces the one shown; an empty push contact is unset", async () => {
  const cfg = {
    cookieSecure: true, host: "10.1.2.3", allowExternalBind: true,
    allowedOrigins: ["https://old.example.org"], pushSubject: "mailto:old@example.org",
  };
  const { ctx } = mkCtx({
    flags: { command: "wizard-plan" },
    answers: { "origin.url": "https://new.example.org", "origin.proxy": "same-host", "origin.pushSubject": "" },
    entries: { "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify(cfg) } },
  });
  const steps = await feature.plan(ctx.answers, ctx);
  const patch = (steps[0] as Extract<import("../types.ts").Step, { kind: "config" }>).patch;
  assert.equal(patch.set?.host, "127.0.0.1", "same-host resets the non-loopback bind");
  assert.equal(patch.set?.allowExternalBind, false, "same-host drops allowExternalBind");
  assert.deepEqual(patch.set?.allowedOrigins, ["https://new.example.org"], "the shown address is replaced, not appended");
  assert.equal(patch.append, undefined, "no old address stays allowed");
  assert.deepEqual(patch.unset, ["pushSubject"], "an emptied push contact is unset");
  assert.equal(patch.set?.pushSubject, undefined);
});

test("[debugger B12] the guidance names the REAL configured port (never a hard-coded 8787)", async () => {
  const { feature } = await import("./origin.ts");
  const { guidanceFor } = await import("./origin.ts");
  assert.ok(guidanceFor(18787).includes("127.0.0.1:18787"), "the answered port is named");
  assert.ok(!guidanceFor(18787).includes(":8787"), "no hard-coded default port when 18787 is set");
  assert.ok(guidanceFor(8787).includes("127.0.0.1:8787"), "the default still works");
  // end to end: the plan prints the ANSWERED port
  const { mkCtx } = await import("../testkit.ts");
  const io = { out: [] as string[], err: [] as string[] };
  const { ctx } = mkCtx({ answers: { "origin.url": "https://a.example.org", "origin.proxy": "same-host", port: 18787 } });
  ctx.io = { out: (s: string): void => { io.out.push(s); }, err: (s: string): void => { io.err.push(s); }, isTty: false };
  const steps = await feature.plan(ctx.answers, ctx);
  assert.ok(steps.some((st) => st.kind === "config"), "the plan is built");
  assert.ok(io.err.join("\n").includes("127.0.0.1:18787"), "the guidance carries the answered port");
});

test("[r2 9] install (not the wizard) keeps the old origin rules: empty push contact and same-host do not rewrite the config", async () => {
  const cfg = { cookieSecure: true, host: "10.1.2.3", allowExternalBind: true, allowedOrigins: ["https://old.example.org"], pushSubject: "mailto:old@example.org" };
  const { ctx } = mkCtx({
    answers: { "origin.url": "https://new.example.org", "origin.proxy": "same-host", "origin.pushSubject": "" },
    entries: { "/home/u/.config/herdr-webui/config.json": { kind: "file", mode: 0o600, uid: 1000, content: JSON.stringify(cfg) } },
  });
  const steps = await feature.plan(ctx.answers, ctx);
  const patch = (steps[0] as Extract<import("../types.ts").Step, { kind: "config" }>).patch;
  assert.equal(patch.set?.host, undefined, "install does not reset a hand-written bind");
  assert.equal(patch.unset, undefined, "install never removes a push contact");
  assert.deepEqual(patch.append, { allowedOrigins: ["https://new.example.org"] }, "install appends the new origin");
});
