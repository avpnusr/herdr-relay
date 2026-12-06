#!/usr/bin/env node
// Reply-box spike (docs/spike-reply-trace.md). THROWAWAY tool: drives ONE throwaway herdr session
// `webui-test-reply<6 alnum>` that it creates and deletes itself. Never touches any other session.
// `agent.prompt` TYPES into a pane: a call without the right session would type into a real agent, so
//   * every herdr CLI call is `herdr --session <NAME> ...` (HERDR_* removed from the child env),
//   * every socket call goes through prompt()/rpc(), which assert that the socket path contains NAME first.
// Usage: node scripts/spike-reply-trace.mjs [all|core|pi]    (core = Q1-Q4 on cat/bash panes, Q6, Q7; pi = real pi for Q4c/Q5; default all)
// Output: lines `+<ms> <kind> <detail>`; screens are printed trimmed. Env and tokens are never printed.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requestOnce } from '../src/server/herdr/socket.ts';

const PROTECTED = new Set(['default', 'myproject', 'docs-site', 'release-bot', 'trading-bot']);
const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789';
const NAME = 'webui-test-reply' + Array.from(randomBytes(6), (b) => alnum[b % alnum.length]).join('');
if (PROTECTED.has(NAME) || !/^webui-test-reply[a-z0-9]{6}$/.test(NAME)) { console.error('refusing session name'); process.exit(2); }
const WHICH = process.argv[2] ?? 'all';
// HERDR_* would redirect the CLI to the owner's session; the tokens must not reach the throwaway panes.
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

// the throwaway's socket, from `session list --json`, checked on EVERY use
let SOCK = '';
const sockOk = () => {
  if (!SOCK.includes(NAME) || !SOCK.includes('/sessions/' + NAME + '/')) throw new Error('socket path is not the throwaway session: refusing');
  return SOCK;
};
const rpc = (method, params = {}) => requestOnce(sockOk(), method, params, process.env);
const snapshot = async () => (await rpc('session.snapshot')).snapshot;
async function prompt(label, target, text, extra = {}) {
  sockOk(); // belt and braces before the one dangerous call
  const t = Date.now();
  let res;
  try {
    const r = await requestOnce(sockOk(), 'agent.prompt', { target, text, ...extra }, process.env);
    res = `ok ${JSON.stringify(r).slice(0, 200)}`;
  } catch (e) {
    res = `ERR code=${String(e?.message ?? e).slice(0, 60)}`;
  }
  const ms = Date.now() - t;
  log('prompt', `${label} target=${target} text=${JSON.stringify(text)} -> ${res} (${ms} ms)`);
  return { res, ms };
}

const screen = (pane, lines = 14) => {
  const txt = herdr('pane', 'read', pane, '--source', 'visible', '--lines', String(lines)).out.replace(/\s+$/, '');
  return txt.split('\n').filter((l, i, a) => i >= a.length - lines).map((l) => '    | ' + l.replace(/\s+$/, '')).join('\n');
};
const show = (label, pane, lines) => console.log(`    [${label}]\n${screen(pane, lines)}`);
const agentRow = async (pane) => {
  const s = await snapshot();
  const p = s.panes.find((x) => x.pane_id === pane);
  const a = s.agents?.find((x) => x.pane_id === pane);
  return `pane.status=${p?.agent_status ?? '-'} agents[]=${a ? `${a.agent}/${a.agent_status}` : 'absent'} terminal_id=${p?.terminal_id ?? '-'}`;
};
const mark = (pane, state, agent = 'pi') => herdr('pane', 'report-agent', pane, '--source', 'spike', '--agent', agent, '--state', state);
const run = (pane, cmd) => herdr('pane', 'run', pane, cmd);
let TMP;
let BIN; // $TMP/bin/<kind>/pi: a symlink named `pi`. herdr refuses agent.prompt unless the agent is the pane's FOREGROUND PROCESS (agent_not_ready), judged by its name
const stubPi = (kind, target) => { const d = path.join(BIN, kind); mkdirSync(d, { recursive: true }); symlinkSync(target, path.join(d, 'pi')); return path.join(d, 'pi'); };
const which = (x) => spawnSync('which', [x], { encoding: 'utf8' }).stdout.trim();
let CATPI, NODEPI, BASHPI;
const newWs = (label) => {
  const r = herdr('workspace', 'create', '--cwd', TMP, '--label', label, '--no-focus');
  return r.json?.result?.root_pane?.pane_id;
};
const waitFor = async (pred, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await pred(); if (v) return v; } catch { /* retry */ } await sleep(150); }
  log('warn ', `timeout waiting for ${what}`);
  return null;
};

// A byte recorder: a raw-mode node process that prints every chunk it reads from the pty with a timestamp (a separate Enter = a separate chunk).
const RECORDER = `node -e 'process.stdin.setRawMode(true);process.stdin.resume();process.stdin.on("data",b=>console.log("CHUNK",Date.now()%100000,JSON.stringify(b.toString("latin1"))))'`;

async function core() {
  // ---- Q1: agent.prompt on a marked `cat -v` pane
  log('scen ', 'Q1: agent.prompt {target: pane id, text} on a cat -v pane marked idle');
  const p1 = newWs('cat');
  run(p1, `${CATPI} -v`);
  await sleep(600);
  mark(p1, 'idle');
  await sleep(700);
  log('snap ', await agentRow(p1));
  await prompt('Q1 socket, no wait', p1, 'SPIKE-LF-1');
  await sleep(800);
  show('cat -v after the socket prompt (the text twice = typed echo + cat output = Enter arrived)', p1, 6);
  const cli = herdr('agent', 'prompt', p1, 'SPIKE-CLI-1');
  log('cli  ', `herdr agent prompt rc=${cli.code} out=${cli.out.trim().slice(0, 160)} err=${cli.err.trim().slice(0, 160)}`);
  await sleep(800);
  show('cat -v after the CLI prompt', p1, 8);

  // ---- Q2: refusals
  log('scen ', 'Q2: guards');
  const shell = newWs('shell'); // plain shell, never marked
  await sleep(800);
  log('snap ', `plain shell: ${await agentRow(shell)}`);
  await prompt('Q2a plain shell (unmarked)', shell, 'echo SPIKE-SHELL-A');
  await sleep(600);
  show('plain shell after the prompt', shell, 5);

  const gone = newWs('exited');
  run(gone, `${CATPI} -v`);
  await sleep(500);
  mark(gone, 'idle');
  await sleep(500);
  herdr('pane', 'send-keys', gone, 'ctrl+d');
  await sleep(1000);
  show('marked pane after Ctrl-D (shell prompt back?)', gone, 4);
  log('snap ', `Q2b after the agent program exited: ${await agentRow(gone)}`);
  await prompt('Q2b marked pane, agent exited (shell prompt back)', gone, 'echo SPIKE-EXITED-B');
  await sleep(700);
  show('exited pane after the prompt (did the shell run it?)', gone, 6);

  await prompt('Q2c missing pane id', 'w9:p99', 'SPIKE-MISSING');
  await prompt('Q2c2 malformed target', 'not-a-pane', 'SPIKE-MISSING');
  const blocked = newWs('blocked');
  run(blocked, `${CATPI} -v`);
  await sleep(500);
  mark(blocked, 'blocked');
  await sleep(600);
  log('snap ', `blocked: ${await agentRow(blocked)}`);
  await prompt('Q2d blocked-marked pane', blocked, 'SPIKE-BLOCKED');
  await sleep(500);
  show('blocked pane after the prompt (nothing typed expected)', blocked, 4);

  // Q2e: a plain bash marked as an agent with NO process named like it; Q2f: the agent process present but not the foreground
  const fg = newWs('fg');
  run(fg, `env PS1='F$ ' ${BASHPI} --norc --noprofile -i`);
  await sleep(1000);
  mark(fg, 'idle');
  await sleep(500);
  await prompt('Q2f agent process (named pi) is the foreground', fg, 'echo SPIKE-FG-OK');
  await sleep(700);
  run(fg, 'sleep 30');
  await sleep(800);
  await prompt('Q2f agent process named pi, but `sleep 30` is the foreground (a program in front of the agent)', fg, 'echo SPIKE-FG-SLEEP');
  await sleep(600);
  show('fg pane (did the text reach sleep?)', fg, 6);
  herdr('pane', 'send-keys', fg, 'ctrl+c');

  // ---- Q3: how the text is delivered (raw chunks)
  log('scen ', 'Q3: delivery, raw bytes with chunk boundaries (node raw-mode recorder)');
  const rec = newWs('rec');
  run(rec, RECORDER.replace(/^node /, `${NODEPI} `));
  await sleep(1200);
  mark(rec, 'idle');
  await sleep(500);
  await prompt('Q3 one line', rec, 'SPIKE-LF-1');
  await sleep(700);
  await prompt('Q3 LF inside', rec, 'SPIKE-LF-1\nSPIKE-LF-2');
  await sleep(700);
  await prompt('Q3 TAB inside', rec, 'a\tb');
  await sleep(700);
  await prompt('Q3 ESC inside (NOT an input rule, only to see what herdr passes)', rec, 'x\u001b[201~y');
  await sleep(700);
  show('recorder', rec, 14);

  // Q7: parameter errors and the size of one delivery (these never reach a real agent: the recorder pane is the target)
  log('scen ', 'Q7: parameter errors, long text');
  const rawCall = async (label, params) => {
    sockOk();
    const t = Date.now();
    let res;
    try { res = `ok ${JSON.stringify(await requestOnce(sockOk(), 'agent.prompt', params, process.env)).slice(0, 80)}`; } catch (e) { res = `ERR code=${String(e?.message ?? e).slice(0, 60)}`; }
    log('prompt', `${label} params=${JSON.stringify(params).slice(0, 80)} -> ${res} (${Date.now() - t} ms)`);
  };
  await rawCall('Q7 empty text', { target: rec, text: '' });
  await rawCall('Q7 text missing', { target: rec });
  await rawCall('Q7 target missing', { text: 'SPIKE-NOTARGET' });
  await rawCall('Q7 text is a number', { target: rec, text: 5 });
  await rawCall('Q7 4000 chars', { target: rec, text: 'x'.repeat(4000) });
  await sleep(800);
  const chunks = herdr('pane', 'read', rec, '--source', 'recent', '--lines', '400').out.split('\n').filter((l) => l.startsWith('CHUNK')).slice(-4).map((l) => l.replace(/x{20,}/g, (m) => `x*${m.length}`));
  log('chunk', `last chunks after the 4000-char prompt: ${JSON.stringify(chunks)}`);

  // ---- Q4: LF and TAB in a bash pane marked as an agent, and in cat -v
  log('scen ', 'Q4: LF and TAB in bash (marked agent) and cat -v');
  const bash = newWs('bash');
  await sleep(800);
  run(bash, `env PS1='B$ ' ${BASHPI} --norc --noprofile -i`);
  await sleep(1000);
  mark(bash, 'idle');
  await sleep(500);
  log('snap ', `bash marked: ${await agentRow(bash)}`);
  await prompt('Q4a bash TAB', bash, 'echo X\tY');
  await sleep(900);
  await prompt('Q4a bash LF', bash, 'echo L1\necho L2');
  await sleep(1200);
  show('bash after TAB and LF prompts', bash, 12);
  await prompt('Q4b cat -v TAB', p1, 'a\tb');
  await prompt('Q4b cat -v LF', p1, 'SPIKE-LF-1\nSPIKE-LF-2');
  await sleep(900);
  show('cat -v after TAB and LF', p1, 12);

  // ---- Q5 (marked stub): a working-marked pane
  log('scen ', 'Q5 stub: a working-marked cat -v pane');
  const w = newWs('working');
  run(w, `${CATPI} -v`);
  await sleep(500);
  mark(w, 'working');
  await sleep(600);
  log('snap ', `working: ${await agentRow(w)}`);
  await prompt('Q5 working-marked pane', w, 'SPIKE-WORKING');
  await sleep(700);
  show('working pane after the prompt', w, 5);
  log('snap ', `working after: ${await agentRow(w)}`);
  return { p1, shell, gone, blocked, rec, bash, w };
}

async function q6() {
  log('scen ', 'Q6: pane id reuse after close+recreate (one tab; then workspaces)');
  const base = newWs('reuse');
  const seen = [];
  for (let i = 0; i < 6; i++) {
    const r = herdr('pane', 'split', base, '--direction', 'right', '--no-focus');
    const pid = r.json?.result?.pane?.pane_id;
    const tid = herdr('pane', 'get', pid).json?.result?.pane?.terminal_id;
    seen.push(pid);
    log('reuse', `split #${i + 1}: pane_id=${pid} terminal_id=${tid}`);
    herdr('pane', 'close', pid);
    await sleep(250);
  }
  log('reuse', `pane ids across 6 create+close: ${seen.join(' ')} -> distinct=${new Set(seen).size}`);
  const wss = [];
  for (let i = 0; i < 4; i++) {
    const r = herdr('workspace', 'create', '--cwd', TMP, '--label', `reuse${i}`, '--no-focus');
    const pane = r.json?.result?.root_pane?.pane_id;
    const tid = r.json?.result?.root_pane?.terminal_id;
    const wid = r.json?.result?.workspace?.workspace_id;
    wss.push(`${wid}/${pane}`);
    log('reuse', `workspace #${i + 1}: ${wid} pane_id=${pane} terminal_id=${tid}`);
    herdr('workspace', 'close', wid);
    await sleep(250);
  }
  log('reuse', `workspace/pane ids: ${wss.join(' ')} -> distinct=${new Set(wss).size}`);
}

async function realPi() {
  log('scen ', 'real pi: Q4c (LF/TAB) and Q5 (mid-turn)');
  const pane = newWs('pi');
  await sleep(600);
  const prov = path.join(os.homedir(), '.pi/agent/npm/node_modules/pi-ollama-cloud');
  const ext = path.join(os.homedir(), '.pi/agent/extensions/herdr-agent-state.ts');
  const real = path.join(os.homedir(), '.pi/agent/bin/pi');
  run(pane, `${real} --no-extensions -e ${prov} -e ${ext} --no-skills --no-context-files --no-session --no-mcp --model ollama-cloud/glm-5.3-flash --thinking off`);
  const det = await waitFor(async () => (await snapshot()).agents?.find((a) => a.pane_id === pane), 60_000, 'pi detected');
  if (!det) { show('pi pane', pane, 10); return; }
  await waitFor(async () => /idle|done/.test(await agentRow(pane)), 30_000, 'pi idle');
  await sleep(2500);
  log('snap ', `pi ready: ${await agentRow(pane)}`);
  await prompt('Q1 real pi', pane, 'Reply with the single word ok. No tools.');
  await waitFor(async () => /working/.test(await agentRow(pane)), 20_000, 'pi working');
  await waitFor(async () => /idle|done/.test(await agentRow(pane)), 90_000, 'pi finished');
  await sleep(1500);
  show('pi after Q1', pane, 10);
  log('snap ', `pi after Q1: ${await agentRow(pane)}`);

  await prompt('Q4c real pi TAB', pane, 'Reply with ok.\tNo tools.');
  await sleep(700);
  show('pi input right after the TAB prompt (was it submitted? is the TAB in the text?)', pane, 10);
  await waitFor(async () => /idle|done/.test(await agentRow(pane)), 90_000, 'pi finished');
  await sleep(1000);
  await prompt('Q4c real pi LF', pane, 'Reply with the word one.\nThen reply with the word two. No tools.');
  await sleep(900);
  show('pi right after the LF prompt', pane, 12);
  await waitFor(async () => /idle|done/.test(await agentRow(pane)), 90_000, 'pi finished');
  await sleep(1500);
  show('pi after the LF prompt finished', pane, 14);

  log('scen ', 'Q5 real pi: a prompt while pi is mid-turn');
  await prompt('Q5 start a long turn', pane, 'Run the bash command `sleep 14` and then reply with the word done.');
  await waitFor(async () => /working/.test(await agentRow(pane)), 30_000, 'pi working');
  await sleep(4000);
  log('snap ', `pi mid-turn: ${await agentRow(pane)}`);
  await prompt('Q5 MID-TURN prompt', pane, 'SPIKE-MID-TURN reply with the word queued. No tools.');
  await sleep(900);
  show('pi right after the mid-turn prompt', pane, 12);
  await waitFor(async () => /idle|done/.test(await agentRow(pane)), 120_000, 'pi finished the long turn');
  await sleep(6000); // a queued prompt would start a second turn now
  log('snap ', `pi later: ${await agentRow(pane)}`);
  show('pi at the end (was SPIKE-MID-TURN queued and answered, or typed into the turn?)', pane, 22);
}

async function main() {
  const before = running();
  log('init ', `sessions before: ${JSON.stringify(before)}`);
  const server = spawn('herdr', ['--session', NAME, 'server'], { env: CLEAN_ENV, detached: true, stdio: 'ignore' });
  server.unref();
  TMP = mkdtempSync(path.join(os.tmpdir(), 'spike-reply-'));
  BIN = path.join(TMP, 'bin');
  CATPI = stubPi('cat', which('cat'));
  NODEPI = stubPi('node', process.execPath);
  BASHPI = stubPi('bash', which('bash'));
  let failed = null;
  try {
    if (!(await waitFor(() => running()[NAME] === true, 20_000, 'session running'))) throw new Error('server did not start');
    SOCK = sessionList().find((s) => s.name === NAME)?.socket_path ?? '';
    sockOk();
    log('init ', `throwaway ${NAME}, socket path checked`);
    herdr('workspace', 'create', '--cwd', TMP, '--label', 'decoy', '--focus');
    if (WHICH === 'all' || WHICH === 'core') { await core(); await q6(); }
    if (WHICH === 'all' || WHICH === 'pi') await realPi();
  } catch (e) {
    failed = e;
    log('error', String(e?.message ?? e).slice(0, 200));
  } finally {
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
