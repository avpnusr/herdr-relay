// The wizard's draft as the page sees it. The server keeps it (setup.save with the revision last seen); nothing is stored in the browser.
// One save is in flight at a time; edits made meanwhile go with the next one. The answers to the other setup.* requests are kept here for the steps.
import type { ClientMsg } from "../../../src/shared/protocol.ts";
import {
  parseSetupServerMsg, validSetupAnswers,
  type SetupAnswers, type SetupClientType, type SetupDraft, type SetupErrorAnswer, type SetupFeatureId, type SetupServerMsg, type SetupSessions, type SetupStateAnswer, type SetupStep, type SetupTeamCatalog,
} from "../../../src/shared/setup.ts";
import { setupHref } from "../route.ts";
import { send, setupHooks, signal, type Signal } from "../store.ts";

export interface SetupEdit { step: SetupStep; features: SetupFeatureId[]; answers: SetupAnswers }
export interface SetupView extends SetupEdit {
  phase: "loading" | "ready";
  /** What the server holds: no draft, one that is open, one that was finished. */
  draft: "none" | "open" | "finished";
  /** [t1-r 1] the open draft was made by "Run setup again" and never opens the wizard by itself. */
  rerunDraft: boolean;
  notice?: string;
  installed: SetupFeatureId[];
  sessions?: SetupSessions;
  teamCatalog?: SetupTeamCatalog;
  /** [r2 10] The real configured port from setup.state. */
  port?: number;
  /** The effective working folder, the default included. */
  workingDir?: string;
}
export type SetupAnswersSeen = { [T in SetupServerMsg["t"]]?: Extract<SetupServerMsg, { t: T }> };
export interface SetupChange { step?: SetupStep; features?: SetupFeatureId[]; answers?: { [K in keyof SetupAnswers]?: SetupAnswers[K] | undefined } }

export interface SetupStore {
  view: Signal<SetupView>;
  answers: Signal<SetupAnswersSeen>;
  /** The last refusal of each request: one must not hide another. */
  errors: Signal<Partial<Record<SetupClientType, SetupErrorAnswer>>>;
  /** `rerun`: only the "Run setup again" link. */
  load(rerun?: true): void;
  /** Shows the change at once and saves it. An answer of `undefined` removes it. */
  update(change: SetupChange): void;
  /** True once the server has everything on screen. */
  flush(): Promise<boolean>;
  hooks: Required<typeof setupHooks>;
}

const NO_ANSWER = "No answer from the server.";
const UNREADABLE = "The server could not read the setup.";
const INVALID = "A value is not valid and is not saved: correct it or empty it.";
const CONFLICT = "Setup was changed in another browser. The newer version is shown; check it and go on.";
const empty = (): SetupEdit => ({ step: 1, features: [], answers: {} });

/** The answers the server's strict parser takes; one that is still wrong stays on screen only. */
const answersWhere = (a: SetupAnswers, valid: boolean): SetupAnswers =>
  Object.fromEntries(Object.entries(a).filter(([k, v]) => (validSetupAnswers({ [k]: v }) !== undefined) === valid)) as SetupAnswers;
const sendable = (e: SetupEdit): SetupEdit => ({ step: e.step, features: e.features, answers: answersWhere(e.answers, true) });
/** Equal whatever the key order. */
const stable = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (typeof x === "object" && x !== null && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const editOf = (d: SetupDraft | null): SetupEdit => (d === null ? empty() : { step: d.step, features: d.features, answers: d.answers });

export function createSetupStore(d: { send(m: ClientMsg): boolean; answerMs?: number }): SetupStore {
  const wait = d.answerMs ?? 10_000;
  const blank = (): SetupView => ({ phase: "loading", draft: "none", rerunDraft: false, installed: [], ...empty() });
  const view = signal<SetupView>(blank());
  const answers = signal<SetupAnswersSeen>({});
  const errors = signal<Partial<Record<SetupClientType, SetupErrorAnswer>>>({});
  let rev = 0;
  let saved: SetupEdit = empty(); // what the server last confirmed
  let flying: { edit: SetupEdit; timer: ReturnType<typeof setTimeout> } | undefined;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let unsentRerun = false; // "Run setup again" tapped while offline: it goes with the next get
  let waiting: ((ok: boolean) => void)[] = [];

  const edit = (): SetupEdit => ({ step: view.get().step, features: view.get().features, answers: view.get().answers });
  const dirty = (): boolean => stable(sendable(edit())) !== stable(saved);
  const patch = (p: Partial<SetupView>): void => view.set({ ...view.get(), ...p });
  const note = (notice: string | undefined): void => {
    const { notice: _old, ...rest } = view.get();
    view.set(notice === undefined ? rest : { ...rest, notice });
  };
  // "saved" is never said while a value on screen could not be sent
  const settle = (ok: boolean): void => {
    if (waiting.length === 0) return;
    const invalid = ok && Object.keys(answersWhere(view.get().answers, false)).length > 0;
    if (invalid) note(INVALID);
    for (const r of waiting.splice(0)) r(ok && !invalid);
  };
  const land = (): void => { if (flying !== undefined) clearTimeout(flying.timer); flying = undefined; };

  const save = (): void => {
    if (flying !== undefined || view.get().phase !== "ready") return;
    if (!dirty()) { settle(true); return; }
    const e = sendable(edit());
    if (!d.send({ t: "setup.save", rev, ...e })) { note("Not connected: not saved yet."); settle(false); return; }
    const timer = setTimeout(() => { flying = undefined; note(`${NO_ANSWER} Not saved yet.`); settle(false); }, wait);
    flying = { edit: e, timer };
  };

  const adopt = (draft: SetupDraft | null): void => {
    rev = draft?.rev ?? 0;
    saved = sendable(editOf(draft));
    patch({ ...editOf(draft) });
  };

  const onState = (m: SetupStateAnswer): void => {
    clearTimeout(loadTimer);
    const first = view.get().phase === "loading";
    if (view.get().draft !== "open" && m.draft !== null && m.draft.finished !== true) note(undefined); // what was said about getting the draft is over
    const { sessions: _s, teamCatalog: _c, workingDir: _w, port: _p, ...rest } = view.get();
    view.set({
      ...rest, phase: "ready", installed: m.installed,
      draft: m.draft === null ? "none" : m.draft.finished ? "finished" : "open",
      rerunDraft: m.draft?.rerun === true,
      ...(m.port !== undefined ? { port: m.port } : {}),
      ...(m.sessions !== undefined ? { sessions: m.sessions } : {}),
      ...(m.teamCatalog !== undefined ? { teamCatalog: m.teamCatalog } : {}),
      ...(m.workingDir !== undefined ? { workingDir: m.workingDir } : {}),
    });
    const theirs = m.draft?.rev ?? 0;
    if (first) { note(undefined); adopt(m.draft); return; }
    if (flying !== undefined) {
      // only the content that was sent confirms it: an earlier setup.get, or another browser's newer draft, does not ("rev" error then)
      if (theirs <= rev || stable(sendable(editOf(m.draft))) !== stable(flying.edit)) return;
      rev = theirs;
      saved = flying.edit;
      land();
      note(undefined);
      save();
      return;
    }
    if (!dirty()) {
      const typed = answersWhere(view.get().answers, false);
      adopt(m.draft);
      patch({ answers: { ...view.get().answers, ...typed } });
      return;
    }
    if (theirs === rev) { note(undefined); save(); return; } // the save never arrived
    if (stable(sendable(editOf(m.draft))) === stable(sendable(edit()))) { rev = theirs; saved = sendable(edit()); note(undefined); settle(true); return; } // it had arrived
    adopt(m.draft);
    note(CONFLICT);
    settle(false);
  };

  const load = (rerun?: true): void => {
    if (rerun === true) unsentRerun = true;
    if (d.send({ t: "setup.get", ...(unsentRerun ? { rerun: true as const } : {}) })) unsentRerun = false;
    clearTimeout(loadTimer);
    if (view.get().phase !== "loading" && view.get().draft === "open") return;
    note(undefined);
    loadTimer = setTimeout(() => note(NO_ANSWER), wait);
  };

  return {
    view,
    answers,
    errors,
    load,
    update(c) {
      const next: Record<string, unknown> = { ...view.get().answers, ...c.answers };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      patch({ ...(c.step !== undefined ? { step: c.step } : {}), ...(c.features !== undefined ? { features: c.features } : {}), answers: next as SetupAnswers });
      save();
    },
    flush() {
      return new Promise<boolean>((resolve) => { waiting.push(resolve); save(); });
    },
    hooks: {
      msg(raw) {
        const m = parseSetupServerMsg(JSON.stringify(raw)); // the server's own strict parser: nothing unchecked is rendered
        if (m === undefined) return;
        if (m.t === "setup.state") { onState(m); answers.set({ ...answers.get(), [m.t]: m }); return; }
        if (m.t === "setup.error" && m.ref !== undefined) errors.set({ ...errors.get(), [m.ref]: m });
        answers.set({ ...answers.get(), [m.t]: m });
        if (m.t === "setup.error" && m.ref === "setup.get" && (view.get().phase === "loading" || view.get().draft !== "open")) { clearTimeout(loadTimer); note(UNREADABLE); return; }
        if (m.t !== "setup.error" || m.ref !== "setup.save" || flying === undefined) return;
        land();
        if (m.code === "rev") { saved = sendable(edit()); note(CONFLICT); load(); } // nothing left to send: the newer draft replaces the screen
        else note("The server did not accept it: not saved.");
        settle(false);
      },
      down() { land(); settle(false); },
      reset() {
        land();
        clearTimeout(loadTimer);
        settle(false);
        rev = 0;
        saved = empty();
        unsentRerun = false;
        view.set(blank());
        answers.set({});
        errors.set({});
      },
    },
  };
}

export const setup: SetupStore = createSetupStore({ send });
Object.assign(setupHooks, setup.hooks);

/** A plain get never makes a draft; this one does, from the current values. */
export function rerunSetup(): void {
  setup.load(true);
  location.hash = setupHref;
}
