#!/usr/bin/env node
// Tab-rename spike (docs/spike-tab-rename-trace.md). THROWAWAY tool: drives ONE throwaway herdr session
// `webui-test-tabren<6 alnum>` that it creates and deletes itself. Never touches any other session.
// Team scripts find tabs by label, so a rename without the right session would break the owner's real team:
//   * every herdr CLI call is `herdr --session <NAME> ...` (HERDR_* removed from the child env),
//   * every socket call goes through rpc(), which asserts that the socket path contains NAME first.
// Usage: node scripts/spike-tab-rename-trace.mjs
// Output: lines `+<ms> <kind> <detail>`. Labels are fixed markers; env and tokens are never printed.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HerdrSocket, requestOnce } from '../src/server/herdr/socket.ts';

const PROTECTED = new Set(['default', 'myproject', 'docs-site', 'release-bot', 'trading-bot']);
const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789';
const NAME = 'webui-test-tabren' + Array.from(randomBytes(6), (b) => alnum[b % alnum.length]).join('');
if (PROTECTED.has(NAME) || !/^webui-test-tabren[a-z0-9]{6}$/.test(NAME)) { console.error('refusing session name'); process.exit(2); }
const DROP = { has: (k) => /TOKEN|KEY|SECRET|PASS/i.test(k) }; // any credential-looking variable stays out of the throwaway panes
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_') && !DROP.has(k)));
const T0 = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (kind, detail) => console.log(`+${String(Date.now() - T0).padStart(6)} ${kind} ${detail}`);

function herdr(...a) {
  const r = spawnSync('herdr', ['--session', NAME, ...a], { env: CLEAN_ENV, encoding: 'utf8' });
  const o = { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  try { o.json = JSON.parse(o.out); } catch { /* not json */ }
  return o;
}
const sessionList = () => JSON.parse(spawnSync('herdr', ['session', 'list', '--json'], { env: CLEAN_ENV, encoding: 'utf8' }).stdout).sessions;
const running = () => Object.fromEntries(sessionList().map((s) => [s.name, s.running]));

let SOCK = '';
const sockOk = () => {
  if (!SOCK.includes(NAME) || !SOCK.includes('/sessions/' + NAME + '/')) throw new Error('socket path is not the throwaway session: refusing');
  return SOCK;
};
const rpc = (method, params = {}) => requestOnce(sockOk(), method, params, process.env);
const snapshot = async () => (await rpc('session.snapshot')).snapshot;
const tabsOf = async () => (await snapshot()).tabs.map((t) => ({ id: t.tab_id, ws: t.workspace_id, label: t.label }));
const labelOf = async (id) => (await tabsOf()).find((t) => t.id === id)?.label;
const show = (s) => JSON.stringify(s);

async function call(label, method, params) {
  sockOk();
  const t = Date.now();
  let res;
  try { res = `ok ${JSON.stringify(await rpc(method, params)).slice(0, 220)}`; } catch (e) { res = `ERR code=${String(e?.message ?? e).slice(0, 60)}`; }
  log('call ', `${label} ${method} ${show(params).slice(0, 110)} -> ${res} (${Date.now() - t} ms)`);
  return res;
}
const waitFor = async (pred, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await pred(); if (v) return v; } catch { /* retry */ } await sleep(50); }
  log('warn ', `timeout waiting for ${what}`);
  return null;
};
let TMP;
const newWs = (label) => herdr('workspace', 'create', '--cwd', TMP, '--label', label, '--no-focus').json?.result;

async function main() {
  const before = running();
  log('init ', `sessions before: ${JSON.stringify(before)}`);
  const server = spawn('herdr', ['--session', NAME, 'server'], { env: CLEAN_ENV, detached: true, stdio: 'ignore' });
  server.unref();
  TMP = mkdtempSync(path.join(os.tmpdir(), 'spike-tabren-'));
  let failed = null;
  let sub;
  try {
    if (!(await waitFor(() => running()[NAME] === true, 20_000, 'session running'))) throw new Error('server did not start');
    SOCK = sessionList().find((s) => s.name === NAME)?.socket_path ?? '';
    sockOk();
    log('init ', `throwaway ${NAME}, socket path checked`);
    const w1 = newWs('ws1');
    const w2 = newWs('ws2');
    const ws1 = w1.workspace.workspace_id;
    const ws2 = w2.workspace.workspace_id;
    const tabA = w1.tab.tab_id;
    const tabB = JSON.parse(herdr('tab', 'create', '--workspace', ws1, '--cwd', TMP, '--label', 'TABREN-B').out).result.tab.tab_id;
    log('init ', `ws1=${ws1} ws2=${ws2} tabA=${tabA} tabB=${tabB}`);

    // ---- Q1: the method, wrong params
    log('scen ', 'Q1: tab.rename {tab_id, label}');
    await call('Q1 ok', 'tab.rename', { tab_id: tabA, label: 'TABREN-1' });
    log('snap ', `label now: ${show(await labelOf(tabA))}`);
    await call('Q1 param tab', 'tab.rename', { tab: tabA, label: 'TABREN-X' });
    await call('Q1 param id', 'tab.rename', { id: tabA, label: 'TABREN-X' });
    await call('Q1 no params', 'tab.rename', {});
    await call('Q1 label missing', 'tab.rename', { tab_id: tabA });
    await call('Q1 label number', 'tab.rename', { tab_id: tabA, label: 5 });
    await call('Q1 extra key', 'tab.rename', { tab_id: tabA, label: 'TABREN-1b', extra: 1 });
    log('snap ', `label now: ${show(await labelOf(tabA))}`);
    const cli = herdr('tab', 'rename', tabA, 'TABREN-CLI');
    log('cli  ', `herdr tab rename rc=${cli.code} out=${cli.out.trim().slice(0, 200)} err=${cli.err.trim().slice(0, 120)}`);

    // ---- Q2: label limits
    log('scen ', 'Q2: label lengths');
    for (const n of [1, 40, 41, 80, 200, 1000]) {
      const label = 'L'.repeat(n);
      const r = await call(`Q2 len ${n}`, 'tab.rename', { tab_id: tabA, label });
      const got = await labelOf(tabA);
      log('snap ', `len ${n}: ${r.startsWith('ok') ? 'accepted' : 'refused'}, stored length ${got?.length} (${got === label ? 'identical' : got === undefined ? 'n/a' : 'CHANGED'})`);
    }
    await call('Q2 empty', 'tab.rename', { tab_id: tabA, label: '' });
    log('snap ', `after empty: ${show(await labelOf(tabA))}`);
    await call('Q2 whitespace', 'tab.rename', { tab_id: tabA, label: '   ' });
    log('snap ', `after whitespace: ${show(await labelOf(tabA))}`);
    await call('Q2 padded', 'tab.rename', { tab_id: tabA, label: '  TABREN-PAD  ' });
    log('snap ', `after padded: ${show(await labelOf(tabA))}`);
    await call('Q2 reset', 'tab.rename', { tab_id: tabA, label: 'TABREN-A' });

    // ---- Q3: id reuse
    log('scen ', 'Q3: tab id reuse (create + close the highest tab, 8 times, two workspaces)');
    const ids = [];
    for (const ws of [ws1, ws2]) {
      for (let i = 0; i < 8; i++) {
        const r = JSON.parse(herdr('tab', 'create', '--workspace', ws, '--cwd', TMP, '--label', `TABREN-C${i}`).out).result;
        const id = r.tab.tab_id;
        ids.push(id);
        log('reuse', `${ws} create #${i + 1}: tab_id=${id}`);
        herdr('tab', 'close', id);
        await sleep(120);
      }
    }
    log('reuse', `ids: ${ids.join(' ')} -> distinct=${new Set(ids).size} of ${ids.length}`);
    // closing a middle tab and creating again
    const m1 = JSON.parse(herdr('tab', 'create', '--workspace', ws2, '--cwd', TMP, '--label', 'TABREN-M1').out).result.tab.tab_id;
    const m2 = JSON.parse(herdr('tab', 'create', '--workspace', ws2, '--cwd', TMP, '--label', 'TABREN-M2').out).result.tab.tab_id;
    herdr('tab', 'close', m1);
    const m3 = JSON.parse(herdr('tab', 'create', '--workspace', ws2, '--cwd', TMP, '--label', 'TABREN-M3').out).result.tab.tab_id;
    log('reuse', `middle close: created ${m1} and ${m2}, closed ${m1}, created ${m3} -> reused ${m3 === m1 || m3 === m2}`);

    // ---- Q4: the event
    log('scen ', 'Q4: tab.renamed event');
    const hs = new HerdrSocket(sockOk());
    const evs = [];
    sub = hs.subscribe([{ type: 'tab.renamed' }], (e) => { evs.push({ t: Date.now(), e }); }, () => log('event', 'subscription lost'));
    await sleep(600);
    const t1 = Date.now();
    await rpc('tab.rename', { tab_id: tabB, label: 'TABREN-EV1' });
    await waitFor(() => evs.length > 0, 3000, 'tab.renamed event');
    log('event', `first rename: ${evs.length} event(s), arrived ${evs[0] ? evs[0].t - t1 : '-'} ms after the call, shape ${show(evs[0]?.e).slice(0, 200)}`);
    const t2 = Date.now();
    await waitFor(async () => (await labelOf(tabB)) === 'TABREN-EV1', 8000, 'snapshot label');
    log('snap ', `snapshot shows the new label ${Date.now() - t1} ms after the call (polled from ${t2 - t1} ms)`);
    const n0 = evs.length;
    await rpc('tab.rename', { tab_id: tabB, label: 'TABREN-EV1' });
    await sleep(1200);
    log('event', `same label again: ${evs.length - n0} new event(s)`);
    const n1 = evs.length;
    const cliR = herdr('tab', 'rename', tabB, 'TABREN-EV2');
    await sleep(800);
    log('event', `CLI rename rc=${cliR.code}: ${evs.length - n1} new event(s)`);
    hs.close();

    // ---- Q5: bad ids
    log('scen ', 'Q5: bad targets');
    await call('Q5 missing tab', 'tab.rename', { tab_id: 'w1:tZZZ', label: 'TABREN-NOPE' });
    await call('Q5 missing ws', 'tab.rename', { tab_id: 'w99:t1', label: 'TABREN-NOPE' });
    await call('Q5 wrong shape', 'tab.rename', { tab_id: 'not-a-tab', label: 'TABREN-NOPE' });
    await call('Q5 empty id', 'tab.rename', { tab_id: '', label: 'TABREN-NOPE' });
    const paneId = (await snapshot()).panes[0].pane_id;
    await call('Q5 pane id as tab_id', 'tab.rename', { tab_id: paneId, label: 'TABREN-NOPE' });
    await call('Q5 workspace id as tab_id', 'tab.rename', { tab_id: ws1, label: 'TABREN-NOPE' });
    log('snap ', `tabs untouched: ${show((await tabsOf()).map((t) => t.label))}`);

    // ---- Q6: duplicates
    log('scen ', 'Q6: duplicate labels');
    await call('Q6 same label on another tab (same workspace)', 'tab.rename', { tab_id: tabB, label: 'TABREN-A' });
    log('snap ', `labels: ${show((await tabsOf()).filter((t) => t.ws === ws1).map((t) => t.label))}`);
    await call('Q6 same label in the other workspace', 'tab.rename', { tab_id: m3, label: 'TABREN-A' });
    await call('Q6 case variant', 'tab.rename', { tab_id: tabB, label: 'tabren-a' });
    await call('Q6 restore', 'tab.rename', { tab_id: tabB, label: 'TABREN-B' });

    // ---- Q7: CLI list
    log('scen ', 'Q7: reading labels back through the CLI');
    const l1 = herdr('tab', 'list');
    log('cli  ', `herdr tab list rc=${l1.code} keys=${show(Object.keys(l1.json ?? {}))} first=${show(l1.json?.result?.tabs?.[0]).slice(0, 260)}`);
    const l2 = herdr('tab', 'list', '--workspace', ws1);
    log('cli  ', `herdr tab list --workspace ${ws1} rc=${l2.code} labels=${show(l2.json?.result?.tabs?.map((t) => [t.tab_id, t.label]))}`);
    const g = herdr('tab', 'get', tabB);
    log('cli  ', `herdr tab get ${tabB} rc=${g.code} out=${g.out.trim().slice(0, 240)}`);

    // ---- Q8: unusual characters
    log('scen ', 'Q8: unusual characters (raw to herdr)');
    const odd = {
      esc: 'TABREN-\u001b[31mred',
      ls: 'TABREN-a\u2028b',
      nbsp: 'TABREN-a\u00a0b',
      tag: 'TABREN-a\u{E0041}b',
      wide: 'TABREN-\u6f22\u5b57',
      zwsp: 'TABREN-a\u200bb',
      bidi: 'TABREN-a\u202eb',
      nul: 'TABREN-a\u0000b',
      newline: 'TABREN-a\nb',
      tab: 'TABREN-a\tb',
    };
    for (const [k, label] of Object.entries(odd)) {
      const r = await call(`Q8 ${k}`, 'tab.rename', { tab_id: tabB, label });
      const got = await labelOf(tabB);
      const esc = (s) => (s === undefined ? 'n/a' : JSON.stringify(s));
      log('snap ', `${k}: sent ${esc(label)} -> stored ${esc(got)} (${r.startsWith('ok') ? 'accepted' : 'refused'}; ${got === label ? 'kept as sent' : 'CHANGED'})`);
    }
    await call('Q8 restore', 'tab.rename', { tab_id: tabB, label: 'TABREN-B' });
  } catch (e) {
    failed = e;
    log('error', String(e?.message ?? e).slice(0, 200));
  } finally {
    try { sub?.(); } catch { /* gone */ }
    herdr('session', 'stop', NAME, '--json');
    await sleep(1000);
    const del = spawnSync('herdr', ['session', 'delete', NAME, '--json'], { env: CLEAN_ENV, encoding: 'utf8' });
    log('clean', `session delete rc=${del.status}`);
    rmSync(TMP, { recursive: true, force: true });
    const after = running();
    log('clean', `sessions after: ${JSON.stringify(after)}`);
    log('clean', `other sessions unchanged: ${JSON.stringify(before) === JSON.stringify(after)}; throwaway gone: ${!(NAME in after)}`);
  }
  if (failed) process.exitCode = 1;
}
main();
