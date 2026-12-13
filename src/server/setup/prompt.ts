// [lc41] T2: the prompts. THE rule: the risk text reaches stderr BEFORE the input is
// read (a recording input proves it); a validate text re-asks; EOF refuses with
// NeedAnswer; the scripted (non-interactive) prompt refuses a consent question whose
// token is not held - ConsentRefused - after printing the risk.
import type { Answers, ConsentToken, Out, Prompt, Question } from "./types.ts";

/** EOF or an unreadable answer: the run refuses (never a default for an asked question). */
export class NeedAnswer extends Error {
  public questionId: string;
  public constructor(questionId: string, text: string) {
    super(text);
    this.name = "NeedAnswer";
    this.questionId = questionId;
  }
}

/** A consent question without its --accept-risk token under a non-interactive run. */
export class ConsentRefused extends Error {
  public token: ConsentToken;
  public risk: string;
  public constructor(token: ConsentToken, risk: string) {
    super(`consent for "${token}" is required (${risk})`);
    this.name = "ConsentRefused";
    this.token = token;
    this.risk = risk;
  }
}

/** The interactive prompt over a readable stream (stdin in production; a recording
 *  input in the tests). One readline interface per ask; the stream itself is never closed. */
export function createPrompt(o: { io: Out; input: NodeJS.ReadableStream }): Prompt {
  // A minimal per-ask line reader (readline is unusable here: its question() never
  // settles on EOF, its reader consumes the stream eagerly - killing every later ask -
  // and closing the interface ends the input for good; all measured). Each ask attaches
  // its own data listener, takes ONE line, then detaches and pauses: no read-ahead, and
  // the input is only consumed while a question actually waits for it (the ordering row).
  const input = o.input as NodeJS.ReadableStream & { on(ev: string, fn: (chunk: unknown) => void): unknown; off?: (ev: string, fn: (chunk: unknown) => void) => unknown; pause?(): void; resume?(): void };
  let buf = "";
  const printed = new Set<string>(); // [live check] each risk text ONCE per run
  const readLine = (): Promise<string | null> =>
    new Promise((res) => {
      let settled = false;
      const done = (line: string | null): void => {
        if (settled) return;
        settled = true;
        input.off?.("data", onData);
        input.off?.("end", onEnd);
        input.pause?.();
        res(line);
      };
      const onData = (chunk: unknown): void => {
        const s = String(chunk);
        const i = s.indexOf("\n");
        if (i === -1) { buf += s; return; }
        const line = buf + s.slice(0, i);
        buf = s.slice(i + 1);
        done(line);
      };
      const onEnd = (): void => { void setImmediate(() => done(null)); }; // a delivered line always wins the macrotask race
      input.on("data", onData);
      input.on("end", onEnd);
      input.resume?.();
    });
  let eof = false;
  return {
    interactive: true,
    ask: async (q: Question): Promise<unknown> => {
      if (q.risk !== undefined && !printed.has(q.id)) { printed.add(q.id); o.io.err(q.risk); } // BEFORE the read, always (the io adds the newline)
      if (eof) throw new NeedAnswer(q.id, "no answer (EOF)");
      for (;;) {
        o.io.err(q.text);
        const line = await readLine();
        if (line === null) {
          eof = true;
          throw new NeedAnswer(q.id, "no answer (EOF)");
        }
        const trimmed = line.trim();
        let value: unknown = trimmed === "" ? q.default : trimmed;
        if (q.kind === "confirm" && typeof value === "string") value = /^[yY](es)?$/.test(value); // an explicit y
        const bad = q.validate(value);
        if (bad !== undefined) {
          o.io.err(bad);
          continue;
        }
        return value;
      }
    },
  };
}

/** [secrev N1] Is this answer the RISKY one? confirm: true; text: non-empty; choice:
 *  off its (safe) default. The safe default never needs its token. */
export function riskyAnswer(q: Question, value: unknown): boolean {
  if (q.kind === "confirm") return value === true;
  if (q.kind === "text") return typeof value === "string" && value !== "";
  return JSON.stringify(value) !== JSON.stringify(q.default); // a choice off its default
}

/** The scripted prompt: answers come from --answers and the defaults; a question whose
 *  consent token is not held refuses on the RISKY answer (the risk printed FIRST). */
export function scriptedPrompt(answers: Answers, consent: ReadonlySet<ConsentToken>, io: Out): Prompt {
  const printed = new Set<string>(); // [live check] each risk text ONCE per run
  return {
    interactive: false,
    ask: async (q: Question): Promise<unknown> => {
      if (q.risk !== undefined && !printed.has(q.id)) { printed.add(q.id); io.err(q.risk); } // before the read AND before any refusal
      const value = answers[q.id] !== undefined ? answers[q.id] : q.default;
      // [secrev N1] the gate fires only on the RISKY answer, never on the safe default
      // (core.linger default false, origin.host default "", ollama.mode default
      // "existing"): a plain `install --yes` must not train blind consent. The risky
      // shape per kind: confirm === true, a non-empty text, a choice off its default.
      if (q.consent !== undefined && !consent.has(q.consent) && riskyAnswer(q, value)) {
        throw new ConsentRefused(q.consent, q.risk ?? q.text);
      }
      const bad = q.validate(value);
      if (bad !== undefined) throw new NeedAnswer(q.id, `${q.id}: ${bad}`);
      return value;
    },
  };
}
