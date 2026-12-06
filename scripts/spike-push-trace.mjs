#!/usr/bin/env node
// Push-notification spike (docs/spike-push-trace.md). THROWAWAY tool: drives ONE throwaway herdr session
// `webui-test-trace<6 alnum>` that it creates and deletes itself. Never touches any other session.
// Usage: node scripts/spike-push-trace.mjs [A|B|all]   (A = report-agent stub, B = real pi; default all)
// Output: one line per observation `+<ms> <kind> <detail>` on stdout (statuses and timestamps only).
// Env is never printed; the child env is process.env minus HERDR_* and the launcher's API tokens.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HerdrSocket, requestOnce } from '../src/server/herdr/socket.ts';

const PROTECTED = new Set(['default', 'myproject', 'docs-site', 'release-bot']);
const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789';
const NAME = 'webui-test-trace' + Array.from(randomBytes(6), (b) => alnum[b % alnum.length]).join('');
if (PROTECTED.has(NAME) || !/^webui-test-trace[a-z0-9]{6}$/.test(NAME)) {
  console.error('refusing session name');
  process.exit(2);
}
const WHICH = process.argv[2] ?? 'all';
// HERDR_* would redirect CLI calls to the owner's session; the tokens must not reach the throwaway panes.
const DROP = { has: (k) => /TOKEN|KEY|SECRET|PASS/i.test(k) }; // any credential-looking variable stays out of the throwaway panes
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_') && !DROP.has(k)));
const SOCK = path.join(os.homedir(), '.config/herdr/sessions', NAME, 'herdr.sock');
const T0 = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (kind, detail) => console.log(`+${String(Date.now() - T0).padStart(6)} ${kind} ${detail}`);

// EVERY call carries --session NAME; the only exception is the read-only session list below.
function herdr(...a) {
  const r = spawnSync('herdr', ['--session', NAME, ...a], { env: CLEAN_ENV, encoding: 'utf8' });
  const o = { code: r.status, out: r.stdout, err: r.stderr };
  try { o.json = JSON.parse(r.stdout); } catch { /* not json */ }
  return o;
}
const sessionList = () => {
  const r = spawnSync('herdr', ['session', 'list', '--json'], { env: CLEAN_ENV, encoding: 'utf8' });
  return JSON.parse(r.stdout).sessions;
};
const running = () => Object.fromEntries(sessionList().map((s) => [s.name, s.running]));

const snap = async () => (await requestOnce(SOCK, 'session.snapshot', {}, process.env)).snapshot;
const paneStatus = (s, pane) => s.panes.find((p) => p.pane_id === pane)?.agent_status ?? '-';
const agentOf = (s, pane) => s.agents?.find((a) => a.pane_id === pane);

// ---- observers: events (what the hub is told) and a 200 ms snapshot poll (what the hub can read) ----
let events = [];
let snaps = [];
let pollTimer;
let sock;
function observe(pane) {
  sock = new HerdrSocket(SOCK);
  const subs = [{ type: 'pane.agent_detected' }, { type: 'pane.agent_status_changed', pane_id: pane }];
  sock.subscribe(subs, (e) => {
    if (e && (e.event === 'pane.agent_status_changed' || e.event === 'pane.agent_detected' || e.event === 'pane_agent_detected')) {
      const d = e.data ?? {};
      events.push({ t: Date.now(), status: d.agent_status ?? e.event });
      log('event', `${e.event} agent=${d.agent ?? '-'} status=${d.agent_status ?? '-'}`);
    }
  }, () => log('event', 'subscription lost'));
  let last = null;
  let busy = false;
  pollTimer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const s = await snap();
      const st = paneStatus(s, pane);
      const ag = agentOf(s, pane);
      const key = `${st}|${ag?.agent_status ?? "-"}|${ag?.agent ?? "-"}|${s.focused_pane_id === pane}|${ag?.state_change_seq ?? "-"}`;
      if (key !== last) {
        last = key;
        snaps.push({ t: Date.now(), status: st });
        log('snap ', `pane.status=${st} agents[].status=${ag?.agent_status ?? '-'} agent=${ag?.agent ?? '-'} focused=${s.focused_pane_id === pane} seq=${ag?.state_change_seq ?? '-'}`);
      }
    } catch { /* server gone */ }
    busy = false;
  }, 200);
}

async function waitFor(pred, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const v = await pred(); if (v) return v; } catch { /* retry */ }
    await sleep(150);
  }
  log('warn ', `timeout waiting for ${what}`);
  return null;
}
const statusNow = async (pane) => paneStatus(await snap(), pane);
const settle = (pane, want, ms) => waitFor(async () => want.includes(await statusNow(pane)), ms, `status in [${want}]`);

function report(pane, state) {
  const r = herdr('pane', 'report-agent', pane, '--source', 'trace', '--agent', 'pi', '--state', state);
  log('step ', `report-agent --state ${state} rc=${r.code}`);
}

async function scenarioA(pane) {
  log('scen ', 'A: report-agent stub');
  for (const st of ['working', 'idle', 'working', 'idle', 'working', 'blocked', 'working', 'idle']) {
    report(pane, st);
    await sleep(1200); // longer than the 200 ms poll, so every state is visible to the snapshot
  }
  // fast flap: three reports with no pause, what can the snapshot skip?
  log('scen ', 'A2: working,idle back to back (no pause)');
  report(pane, 'working');
  report(pane, 'idle');
  await sleep(1500);
  herdr('pane', 'release-agent', pane, '--source', 'trace', '--agent', 'pi');
  await sleep(800);
}

function send(pane, text) {
  herdr('pane', 'send-text', pane, text);
  herdr('pane', 'send-keys', pane, 'Enter');
  log('step ', `prompt sent: ${JSON.stringify(text)}`);
}

async function scenarioB(pane) {
  log('scen ', 'B: real pi');
  // Only the model provider and herdr's own state extension are loaded: no intercom/knot/subagents side effects.
  const prov = path.join(os.homedir(), '.pi/agent/npm/node_modules/pi-ollama-cloud');
  const ext = path.join(os.homedir(), '.pi/agent/extensions/herdr-agent-state.ts');
  const real = path.join(os.homedir(), '.pi/agent/bin/pi');
  const cmd = `${real} --no-extensions -e ${prov} -e ${ext} --no-skills --no-context-files --no-session --no-mcp --model ollama-cloud/glm-5.3-flash --thinking off`;
  herdr('pane', 'run', pane, cmd);
  log('step ', 'pi started in pane');
  const det = await waitFor(async () => agentOf(await snap(), pane), 60_000, 'agent detected');
  if (!det) return false;
  await settle(pane, ['idle', 'done'], 30_000);
  await sleep(3000);

  log('scen ', 'B1: one-line prompt that finishes');
  send(pane, 'Reply with the single word ok. No tools.');
  await waitFor(async () => (await statusNow(pane)) === 'working', 30_000, 'working');
  await settle(pane, ['idle', 'done'], 90_000);
  await sleep(4000);
  const afterB1 = await statusNow(pane);

  log('scen ', `B4: focus attempts after B1 (status before: ${afterB1})`);
  for (const args of [['agent', 'focus', pane], ['tab', 'focus', (await snap()).panes.find((p) => p.pane_id === pane).tab_id], ['workspace', 'focus', (await snap()).panes.find((p) => p.pane_id === pane).workspace_id]]) {
    const r = herdr(...args);
    log('step ', `${args.slice(0, 2).join(' ')} rc=${r.code}`);
    await sleep(1500);
  }
  await sleep(1500);

  log('scen ', 'B2: plain question to the owner, then wait');
  send(pane, 'Ask me one short question about my favourite colour and stop. Do not use tools.');
  await waitFor(async () => (await statusNow(pane)) === 'working', 30_000, 'working');
  await settle(pane, ['idle', 'done', 'blocked'], 90_000);
  await sleep(6000); // it is now waiting for the owner: does anything flip to blocked?

  log('scen ', 'B3: approval-style prompt');
  const vis = herdr('pane', 'read', pane, '--source', 'visible', '--lines', '3').out ?? '';
  log('note ', `pi has no approval/permission prompt in this install (checked: no emitter of herdr:blocked; tools run unprompted); visible tail ${vis.trim().split('\n').length} lines`);
  return true;
}

async function main() {
  const before = running();
  log('init ', `sessions before: ${JSON.stringify(before)}`);
  const server = spawn('herdr', ['--session', NAME, 'server'], { env: CLEAN_ENV, detached: true, stdio: 'ignore' });
  server.unref();
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'spike-trace-'));
  let failed = null;
  try {
    if (!(await waitFor(() => running()[NAME] === true, 20_000, 'session running'))) throw new Error('server did not start');
    // a focused decoy workspace, so the traced panes are NOT focused (a focused pane never shows `done`)
    herdr('workspace', 'create', '--cwd', tmp, '--label', 'decoy', '--focus');
    const w = herdr('workspace', 'create', '--cwd', tmp, '--label', 'trace', '--no-focus');
    const pane = w.json?.result?.root_pane?.pane_id;
    if (!pane) throw new Error('no pane');
    log('init ', `pane ${pane}`);
    observe(pane);
    await sleep(600);
    if (WHICH === 'A' || WHICH === 'all') await scenarioA(pane);
    if (WHICH === 'B' || WHICH === 'all') {
      if (WHICH === 'all') { // scenario A left a released stub; use a fresh pane for the real pi
        const w2 = herdr('workspace', 'create', '--cwd', tmp, '--label', 'trace-b', '--no-focus');
        const pane2 = w2.json?.result?.root_pane?.pane_id;
        clearInterval(pollTimer); sock.close(); observe(pane2);
        await scenarioB(pane2);
      } else await scenarioB(pane);
    }
  } catch (e) {
    failed = e;
    log('error', String(e?.message ?? e).slice(0, 200));
  } finally {
    clearInterval(pollTimer);
    try { sock?.close(); } catch { /* gone */ }
    // cleanup: stop and delete ONLY our throwaway
    herdr('session', 'stop', NAME, '--json');
    await sleep(1000);
    const del = spawnSync('herdr', ['session', 'delete', NAME, '--json'], { env: CLEAN_ENV, encoding: 'utf8' });
    log('clean', `session delete rc=${del.status}`);
    rmSync(tmp, { recursive: true, force: true });
    const after = running();
    log('clean', `sessions after: ${JSON.stringify(after)}`);
    const same = JSON.stringify(before) === JSON.stringify(after);
    log('clean', `other sessions unchanged: ${same}; throwaway gone: ${!(NAME in after)}`);
    log('stat ', `events=${events.length} snaps=${snaps.length}`);
  }
  if (failed) process.exitCode = 1;
}
main();
