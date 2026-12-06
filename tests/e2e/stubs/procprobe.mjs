// Run INSIDE a transient unit with the app's hardening (tests/e2e/unit.test.ts): can a NoNewPrivileges process under TasksMax/MemoryMax read what the lifecycle's
// ownership proof reads? Args: <session socket path> <session unit MainPID> <session unit name>. Prints one JSON line; never any pane data.
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
const [socket, mainPid, unit] = process.argv.slice(2);
const out = { nnp: /NoNewPrivs:\s*(\d)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1], errors: [] };
const tryIt = (what, fn) => { try { return fn(); } catch (e) { out.errors.push(`${what}: ${e.code ?? e.message}`); return undefined; } };
const net = tryIt("/proc/net/unix", () => readFileSync("/proc/net/unix", "utf8"));
const rows = (net ?? "").split("\n").filter((l) => l.endsWith(socket));
out.unixRows = rows.length;
out.listeningRows = rows.filter((l) => l.split(/\s+/)[3] === "00010000" && l.split(/\s+/)[5] === "01").length;
const inode = rows.map((l) => l.split(/\s+/)[6]);
const cg = tryIt(`/proc/${mainPid}/cgroup`, () => readFileSync(`/proc/${mainPid}/cgroup`, "utf8"));
out.cgroupMatchesUnit = (cg ?? "").split("\n").some((l) => l.startsWith("0::") && l.endsWith(`/${unit}`));
const cgPath = (cg ?? "").split("\n").find((l) => l.startsWith("0::"))?.slice(3);
const procs = cgPath ? (tryIt("cgroup.procs", () => readFileSync(`/sys/fs/cgroup${cgPath}/cgroup.procs`, "utf8").split("\n").filter(Boolean)) ?? []) : [];
out.cgroupProcs = procs.length;
out.holders = 0;
for (const pid of procs) {
  const fds = tryIt(`/proc/${pid}/fd`, () => readdirSync(`/proc/${pid}/fd`)) ?? [];
  for (const fd of fds) {
    const target = tryIt(`/proc/${pid}/fd/${fd}`, () => readlinkSync(`/proc/${pid}/fd/${fd}`));
    if (target && inode.some((i) => target === `socket:[${i}]`)) out.holders++;
  }
}
console.log(JSON.stringify(out));
