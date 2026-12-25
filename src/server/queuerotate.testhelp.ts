// Shared by the queue rotation and history tests (lc98).
import { after } from "node:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeQueueEvent, foldQueue, isClosed, type QueueEvent } from "../shared/queue.ts";

const roots: string[] = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
export const tmpQueue = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "qrot-")));
  roots.push(d);
  chmodSync(d, 0o700);
  return d;
};

export const WORKERS = ["backend", "frontend", "tests"];
const enc = (e: QueueEvent): string => encodeQueueEvent(e);
export const add = (id: string, worker: string, task: string, ts: number, title?: string): QueueEvent =>
  ({ t: "add", id, worker, task, brief: `/p/.herdr-team/briefs/${task}.md`, dir: "/p", by: "lead", ts, ...(title !== undefined ? { title } : {}) });

/** A seeded random log. Server-only events (sent, unsent, drop) target open entries only, as in real life. */
export function randomLog(seed: number, n: number, from: QueueEvent[] = []): QueueEvent[] {
  let s = seed >>> 0;
  const rnd = (k: number): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * k); };
  const pick = <T>(a: T[]): T | undefined => (a.length === 0 ? undefined : a[rnd(a.length)]);
  const out = [...from];
  let id = from.length + seed * 100_000, ts = 1000 + from.length * 10;
  const nid = (): string => (++id).toString(16).padStart(8, "0");
  const lines = out.map(enc);
  const push = (e: QueueEvent): void => { out.push(e); lines.push(enc(e)); };
  for (let i = 0; i < n; i++) {
    const q = foldQueue(lines.join(""), null);
    const w = pick(WORKERS)!, task = `t${rnd(25)}`;
    ts += 10;
    const unsent = pick(q.entries.filter((e) => e.sentAt === undefined && !e.dropped && !isClosed(e)));
    const running = pick(q.entries.filter((e) => e.sentAt !== undefined && e.doneAt === undefined));
    const openA = pick(q.assigns.filter((a) => !isClosed(a) && !a.dropped));
    const anyA = pick(q.assigns);
    switch (rnd(16)) {
      case 0: case 1: push(add(nid(), w, task, ts, rnd(2) ? "Do it" : undefined)); break;
      case 2: push({ t: "assign", id: nid(), task, worker: w, from: "lead", by: "lead", kind: "task", title: "Recorded", dir: "/p", ts }); break;
      case 3: case 4: if (unsent) push({ t: "sent", id: unsent.id, ts }); break;
      case 5: if (running) push({ t: "unsent", id: running.id }); break;
      case 6: case 7: {
        const x = running ?? openA;
        if (x) push({ t: "done", task: x.task, worker: x.worker, by: "worker", ts, ...(rnd(2) ? { summary: "done" } : {}) });
        break;
      }
      case 8: if (openA) {
        const total = 3, done = rnd(total + 1);
        push({ t: "progress", task: openA.task, worker: openA.worker, label: `step ${i}`, done, total, ts });
      } break;
      case 9: if (unsent) push({ t: "drop", id: unsent.id }); break;
      case 10: if (anyA) push({ t: "amend", id: anyA.id, ts, title: `T ${i}`, mission: rnd(2) ? "" : "alpha" }); break;
      case 11: if (openA) push({ t: "cancel", id: openA.id, ts, ...(rnd(2) ? { final: true as const } : {}) }); break;
      case 12: if (anyA) push({ t: "deliver", id: nid(), task: anyA.task, worker: anyA.worker, a: anyA.id, files: [{ name: `f${rnd(3)}.md`, sha: "a".repeat(64), size: i }], by: "worker", dir: "/p", ts }); break;
      case 13: push(rnd(2) ? { t: "hold", worker: rnd(5) ? w : "*" } : { t: "release", worker: rnd(5) ? w : "*" }); break;
      case 14: push(rnd(3) ? { t: "wait", worker: w, on: "lead", text: "waiting", dir: "/p", by: "worker", ts } : { t: "resume", worker: w }); break;
      default: push(rnd(3) ? { t: "ask", id: nid(), text: "Which one?", ...(rnd(2) ? { task } : {}), dir: "/p", ts } : { t: "askclear" });
    }
  }
  return out;
}
