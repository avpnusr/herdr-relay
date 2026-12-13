// [lc41] T2: the prompts. THE ordering row: the risk text reaches stderr BEFORE the
// input is read (a recording input stream proves it) - for every consent token.
// Non-interactive + a consent question without the token = ConsentRefused (exit 2 upstream).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createPrompt, scriptedPrompt, NeedAnswer, ConsentRefused, riskyAnswer } from "./prompt.ts";
import type { ConsentToken, Out, Question } from "./types.ts";

const mkIo = (): { io: Out; out: string[]; err: string[] } => {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (s) => void out.push(s), err: (s) => void err.push(s), isTty: false }, out, err };
};

/** A recording input: scripted lines; every read() call is time-stamped against the io log. */
const recordingInput = (lines: string[]): { input: Readable; readEvents(): number } => {
  let reads = 0;
  const input = new Readable({
    read() {
      reads += 1;
      const line = lines.shift();
      if (line === undefined) this.push(null);
      else this.push(`${line}\n`);
    },
  });
  return { input, readEvents: () => reads };
};

const confirm = (o: { id?: string; risk?: string; consent?: ConsentToken; kind?: "confirm" | "text" | "choice" } = {}): Question => ({
  id: o.id ?? "q",
  text: "the question text",
  ...(o.risk !== undefined ? { risk: o.risk } : {}),
  kind: o.kind ?? "confirm",
  default: o.kind === "text" ? "typed-default" : false,
  ...(o.kind === "choice" ? { choices: ["a", "b"] } : {}),
  ...(o.consent !== undefined ? { consent: o.consent } : {}),
  validate: (v: unknown) => (typeof v === "boolean" || typeof v === "string" ? undefined : "not a boolean"),
});

test("risk text is printed before the answer is read (the recording input)", async () => {
  const risks: Record<ConsentToken, string> = {
    "claude": "RISK-claude: reads your OAuth token",
    "containers": "RISK-containers: whole projects run in a container",
    "signing-key": "RISK-signing-key: one shared key",
    "linger": "RISK-linger: keeps running without a login",
    "lan-bind": "RISK-lan-bind: the app listens on another interface",
    "ollama-create": "RISK-ollama-create: the key is copied from pi",
  };
  for (const token of Object.keys(risks) as ConsentToken[]) {
    const { input, readEvents } = recordingInput(["y"]);
    // every err line records the read counter AT THE MOMENT it was printed
    const err: Array<{ line: string; reads: number }> = [];
    const io: Out = { out: () => {}, err: (s) => void err.push({ line: s, reads: readEvents() }), isTty: false };
    const p = createPrompt({ io, input });
    const answer = await p.ask(confirm({ id: `c-${token}`, risk: risks[token], consent: token }));
    assert.equal(answer, true, `${token}: an explicit y`);
    const riskAt = err.find((e) => e.line === risks[token]);
    assert.ok(riskAt !== undefined, `${token}: the risk line was printed`);
    assert.equal(riskAt.reads, 0, `${token}: the risk is on stderr BEFORE the input is read (reads so far: ${riskAt.reads})`);
    assert.ok(err[1] !== undefined && err[1].line === "the question text", "the question text follows the risk");
  }
});


test("non-interactive RISKY answer with consent and no token throws ConsentRefused and prints the risk", async () => {
  const { io, err } = mkIo();
  const p = scriptedPrompt({ q: true }, new Set<ConsentToken>(), io);
  // the risky answer (true) refuses [secrev N1: the safe default false would pass]
  await assert.rejects(p.ask(confirm({ id: "q", risk: "RISK-x: the risk", consent: "claude" })), (e: unknown): boolean => {
    if (!(e instanceof ConsentRefused)) return false;
    assert.equal(e.token, "claude", "the refusal names the token");
    return true;
  }, "ConsentRefused");
  assert.ok(err.includes("RISK-x: the risk"), "the risk is printed BEFORE the refusal");
  // with the token the risky answer passes; the default applies once the token is held
  const p2 = scriptedPrompt({ cc: true }, new Set<ConsentToken>(["claude"]), mkIo().io);
  const a = await p2.ask(confirm({ consent: "claude", id: "cc" }));
  assert.equal(a, true, "the risky answer applies once the token is held");
  assert.equal(scriptedPrompt({}, new Set<ConsentToken>(["claude"]), mkIo().io).interactive, false);
});

test("validate text re-asks", async () => {
  const { io, err } = mkIo();
  const q = confirm({ kind: "text", id: "t" });
  q.validate = (v: unknown) => (typeof v === "string" && v.length >= 2 ? undefined : "too short");
  const p = createPrompt({ io, input: recordingInput(["x", "good-answer"]).input });
  const a = await p.ask(q);
  assert.equal(a, "good-answer", "the invalid first answer is re-asked");
  assert.ok(err.some((l) => l.includes("too short")), "the validate text is printed");
});

test("EOF refuses", async () => {
  const { io } = mkIo();
  const p = createPrompt({ io, input: recordingInput([]).input });
  await assert.rejects(p.ask(confirm({ id: "eof" })), (e: unknown) => e instanceof NeedAnswer, "EOF throws NeedAnswer");
});

test("default answer on Enter", async () => {
  const { io } = mkIo();
  const p = createPrompt({ io, input: recordingInput([""]).input });
  const a = await p.ask(confirm({ id: "def" }));
  assert.equal(a, false, "an empty line takes the default");
  const p2 = createPrompt({ io, input: recordingInput([""]).input });
  const q = confirm({ kind: "text", id: "def2" });
  assert.equal(await p2.ask(q), "typed-default", "the text default too");
});

test("[secrev N1] the token gate fires only on the RISKY answer (the safe default never needs consent)", async () => {
  const linger = confirm({ id: "core.linger", risk: "RISK-linger", consent: "linger" }); // default false
  const io = mkIo().io;
  // the SAFE default (false) passes without the token
  const safe = scriptedPrompt({}, new Set<ConsentToken>(), io);
  assert.equal(await safe.ask(linger), false, "linger false without the token passes");
  // the RISKY answer (true) refuses without the token
  await assert.rejects(scriptedPrompt({ "core.linger": true }, new Set<ConsentToken>(), io).ask(linger), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "linger");
    return true;
  }, "linger true without the token refuses");
  // and with the token the risky answer passes
  assert.equal(await scriptedPrompt({ "core.linger": true }, new Set<ConsentToken>(["linger"]), io).ask(linger), true);
  // a text question: empty (the safe default) passes, a typed host refuses
  const host: Question = { id: "origin.host", text: "host?", risk: "RISK-lan", kind: "text", default: "", consent: "lan-bind", validate: () => undefined };
  assert.equal(await scriptedPrompt({}, new Set<ConsentToken>(), io).ask(host), "", "empty host passes");
  await assert.rejects(scriptedPrompt({ "origin.host": "10.0.0.5" }, new Set<ConsentToken>(), io).ask(host), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "lan-bind");
    return true;
  }, "a typed host refuses without the token");
  // a choice off its default is the risky one
  const mode: Question = { id: "ollama.mode", text: "mode?", kind: "choice", default: "existing", choices: ["existing", "create-from-pi"], consent: "ollama-create", validate: () => undefined };
  assert.equal(await scriptedPrompt({}, new Set<ConsentToken>(), io).ask(mode), "existing", "the default choice passes");
  await assert.rejects(scriptedPrompt({ "ollama.mode": "create-from-pi" }, new Set<ConsentToken>(), io).ask(mode), (e: unknown): boolean => {
    assert.ok(e instanceof ConsentRefused && e.token === "ollama-create");
    return true;
  }, "create-from-pi refuses without the token");
  // the exported predicate pins the shapes
  assert.equal(riskyAnswer(linger, false), false);
  assert.equal(riskyAnswer(linger, true), true);
  assert.equal(riskyAnswer(host, ""), false);
  assert.equal(riskyAnswer(host, "h"), true);
  assert.equal(riskyAnswer(mode, "existing"), false);
  assert.equal(riskyAnswer(mode, "create-from-pi"), true);
});
