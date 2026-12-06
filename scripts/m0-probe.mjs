#!/usr/bin/env node
// M0 spike probe (docs/spike-m0.md). Drives a THROWAWAY herdr session only.
// Usage: node scripts/m0-probe.mjs <size|takeover|osc|scroll|backpressure|all> --session webui-test-<id>
// The session must already be running (setsid herdr --session webui-test-<id> server) and is never stopped here.
// Each experiment creates its own workspace inside that session; nothing outside it is touched.
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const exp = args[0] ?? 'all';
const si = args.indexOf('--session');
const SESSION = si >= 0 ? args[si + 1] : process.env.M0_SESSION;
if (!SESSION || !/^webui-test-[A-Za-z0-9]+$/.test(SESSION)) {
  console.error('need --session webui-test-<id> (refusing anything else)');
  process.exit(2);
}
const SOCK = path.join(os.homedir(), '.config/herdr/sessions', SESSION, 'herdr.sock');
// Panes export HERDR_*; they would redirect CLI calls to another session, so strip them.
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HERDR_')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

function herdr(...a) {
  const r = spawnSync('herdr', ['--session', SESSION, ...a], { env: CLEAN_ENV, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const c = net.connect(SOCK);
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) { c.end(); resolve(JSON.parse(buf.slice(0, i))); }
    });
    c.on('error', reject);
    c.write(JSON.stringify({ id: '1', method, params }) + '\n');
  });
}

// `herdr terminal session observe|control` child; decodes frames, keeps the closed reason.
function bridge(mode, pane, { cols, rows, takeover = false, readStdout = true } = {}) {
  const a = ['--session', SESSION, 'terminal', 'session', mode, pane];
  if (takeover) a.push('--takeover');
  if (cols) a.push('--cols', String(cols));
  if (rows) a.push('--rows', String(rows));
  const ch = spawn('herdr', a, { env: CLEAN_ENV, stdio: [mode === 'observe' ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  const b = { ch, frames: [], events: [], closed: null, exit: null, stderr: '' };
  let buf = '';
  b.onData = (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let o; try { o = JSON.parse(line); } catch { b.events.push({ raw: line.slice(0, 200) }); continue; }
      if (o.type === 'terminal.frame') {
        o.ansi = Buffer.from(o.bytes, 'base64').toString('latin1');
        delete o.bytes;
        b.frames.push(o);
      } else {
        if (o.type === 'terminal.closed') b.closed = o.reason;
        b.events.push(o);
      }
    }
  };
  if (readStdout) ch.stdout.on('data', b.onData);
  ch.stderr.on('data', (d) => { b.stderr += d; });
  b.done = new Promise((r) => ch.on('close', (code, sig) => { b.exit = { code, sig }; r(b); }));
  b.send = (o) => ch.stdin.write(JSON.stringify(o) + '\n');
  b.kill = () => ch.kill('SIGTERM');
  return b;
}

const mkPane = async (label) => herdr('workspace', 'create', '--cwd', '/tmp', '--label', label, '--no-focus').json().result.root_pane.pane_id;
const visible = (pane, n = 8) => herdr('pane', 'read', pane, '--source', 'visible', '--lines', String(n)).out;
const scrollOf = (pane) => herdr('pane', 'get', pane).json().result.pane.scroll;
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '');
async function type(pane, text) { herdr('pane', 'send-text', pane, text); herdr('pane', 'send-keys', pane, 'Enter'); await sleep(700); }
async function stty(pane) { await type(pane, 'echo SZ $(stty size)'); return visible(pane, 4).split('\n').filter((l) => /^SZ /.test(l)).at(-1); }

const experiments = {
  // items 1 (+5 size part)
  async size() {
    const pane = await mkPane('probe-size');
    await sleep(500);
    log('pty size before:', await stty(pane));
    const o = bridge('observe', pane, { cols: 200, rows: 60 });
    await sleep(1200); o.kill(); await o.done;
    log(`observe --cols 200 --rows 60: frame ${o.frames[0]?.width}x${o.frames[0]?.height}; pty after:`, await stty(pane));
    const o2 = bridge('observe', pane, {});
    await sleep(1200); o2.kill(); await o2.done;
    log(`observe without size args: frame ${o2.frames[0]?.width}x${o2.frames[0]?.height}; pty after:`, await stty(pane));
    const c = bridge('control', pane, { cols: 70, rows: 15 });
    await sleep(1200); c.kill(); await c.done;
    log(`control --cols 70 --rows 15 then SIGTERM: frame ${c.frames[0]?.width}x${c.frames[0]?.height}; pty after release:`, await stty(pane));
    await sleep(2000);
    log('pty 2 s later:', await stty(pane));
    const d = bridge('control', pane, {});
    await sleep(1200); d.kill(); await d.done;
    log(`control without size args: frame ${d.frames[0]?.width}x${d.frames[0]?.height}; pty after:`, await stty(pane));
    const e = bridge('control', pane, { cols: 120, rows: 40 });
    await sleep(1200); e.kill(); await e.done;
    log('control --cols 120 --rows 40 (= pty size before this call):', await stty(pane));
  },

  // item 5 (bridge vs bridge)
  async takeover() {
    const pane = await mkPane('probe-takeover');
    await sleep(500);
    const a = bridge('control', pane, { cols: 100, rows: 30 });
    await sleep(1000);
    const b = bridge('control', pane, { cols: 100, rows: 30 });
    await b.done;
    log('2nd control without --takeover: exit', JSON.stringify(b.exit), 'frames', b.frames.length, 'events', JSON.stringify(b.events));
    const o = bridge('observe', pane, { cols: 100, rows: 30 });
    await sleep(800);
    log('observer next to an active controller: frames', o.frames.length);
    const c = bridge('control', pane, { cols: 100, rows: 30, takeover: true });
    await sleep(1000);
    log('1st controller after --takeover: closed reason =', JSON.stringify(a.closed), 'exit', JSON.stringify(a.exit));
    log('observer after takeover: closed =', o.closed, '(still running:', o.exit === null, ') ; taker frames', c.frames.length);
    o.kill(); c.kill(); await Promise.all([o.done, c.done]);
  },

  // item 8
  async osc() {
    const pane = await mkPane('probe-osc');
    await sleep(500);
    const o = bridge('observe', pane, { cols: 100, rows: 30 });
    await sleep(800);
    const mark = o.frames.length;
    herdr('pane', 'run', pane, `printf '\\033]52;c;?\\007\\033]8;;javascript:x\\033\\\\XLINK\\033]8;;\\033\\\\\\033]0;PROBE-TITLE\\007\\033[c\\033[6n\\033]52;c;aGVsbG8=\\007\\n'`);
    await sleep(1500);
    const text = o.frames.slice(mark).map((f) => f.ansi).join('');
    const has = (re) => re.test(text);
    log('frames after printf:', o.frames.length - mark);
    log('OSC 52 in frames:', has(/\x1b\]52;/));
    log('OSC 8 with javascript: in frames:', has(/\x1b\]8;[^\x07\x1b]*;javascript:/), '| any OSC 8:', has(/\x1b\]8;/));
    log('OSC 0/2 title in frames:', has(/\x1b\](0|2);/), '| PROBE-TITLE text:', has(/PROBE-TITLE/));
    log('DA1 query (CSI c):', has(/\x1b\[c/), '| DSR (CSI 6 n):', has(/\x1b\[6n/));
    log('pane title per snapshot:', JSON.stringify(herdr('pane', 'get', pane).json().result.pane.terminal_title));
    log('raw (post-printf frames, first 500 chars):', JSON.stringify(text.slice(0, 500)));
    o.kill(); await o.done;
  },

  // item 4
  async scroll() {
    const pane = await mkPane('probe-scroll');
    await sleep(500);
    await type(pane, 'seq 1 300');
    await sleep(500);
    log('pane scroll info after seq 1 300:', JSON.stringify(scrollOf(pane)));
    const n = (src) => herdr('pane', 'read', pane, '--source', src, '--lines', '1000').out.trim().split('\n').length;
    log('pane read line counts: visible', n('visible'), 'recent', n('recent'));
    const c = bridge('control', pane, { cols: 100, rows: 30 });
    await sleep(1000);
    const n0 = c.frames.length;
    log('control first frame is full:', c.frames[0]?.full, 'text tail:', JSON.stringify(plain(c.frames[0]?.ansi ?? '').replace(/ +/g, ' ').slice(-60)));
    c.send({ type: 'terminal.scroll', lines: 10, direction: 'up' });
    await sleep(800);
    log('after terminal.scroll {lines:10,direction:"up"}: new frames', c.frames.length - n0, 'events', JSON.stringify(c.events), 'stderr', JSON.stringify(c.stderr.slice(0, 200)));
    log('pane scroll info while scrolled:', JSON.stringify(scrollOf(pane)));
    const last = c.frames.at(-1);
    log('last frame full:', last?.full, 'text:', JSON.stringify(plain(last?.ansi ?? '').replace(/ +/g, ' ').slice(0, 100)));
    const o = bridge('observe', pane, { cols: 100, rows: 30 });
    await sleep(800);
    log('observer joining while controller is scrolled: first frame text:', JSON.stringify(plain(o.frames[0]?.ansi ?? '').replace(/ +/g, ' ').slice(0, 100)));
    c.kill(); await c.done;
    log('pane scroll info after controller exit:', JSON.stringify(scrollOf(pane)));
    o.kill(); await o.done;
  },

  // item 2: stdout of the child not read for 30 s while the pane prints 50 MB
  async backpressure() {
    const pane = await mkPane('probe-bp');
    await sleep(500);
    const o = bridge('observe', pane, { cols: 100, rows: 30, readStdout: false });
    o.ch.stdout.pause();
    await sleep(500);
    const t0 = Date.now();
    herdr('pane', 'run', pane, 'yes | head -c 50000000; echo BP-DONE-$((6*7))');
    let doneAt = null;
    const marks = [];
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const ok = visible(pane, 6).includes('BP-DONE-42');
      marks.push(ok ? 1 : 0);
      if (ok && doneAt === null) doneAt = (Date.now() - t0) / 1000;
    }
    log('pane finished 50 MB while the observer stdout was NOT read:', doneAt !== null, doneAt !== null ? `after ${doneAt.toFixed(1)} s` : '', 'per-second:', marks.join(''));
    let got = 0;
    o.ch.stdout.on('data', (d) => { got += d.length; o.onData(d); });
    o.ch.stdout.resume();
    await sleep(3000);
    log('after resuming reads: bytes delivered', got, 'frames', o.frames.length, '| child alive:', o.exit === null);
    log('frames (seq/full/size):', o.frames.map((f) => `${f.seq}/${f.full ? 'F' : 'd'}/${f.width}x${f.height}`).join(' '));
    o.kill(); await o.done;
    log('child exit', JSON.stringify(o.exit));
  },
};

const list = exp === 'all' ? ['size', 'takeover', 'osc', 'scroll'] : [exp];
if (list.some((e) => !experiments[e])) { console.error('unknown experiment', exp); process.exit(2); }
for (const e of list) { log(`\n=== ${e} ===`); await experiments[e](); }
