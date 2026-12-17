import { tmpDir } from "./testtmp.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createECDH } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOrCreateVapid } from "./vapid.ts";

const dirs: string[] = [];
const tmp = (): string => {
  const d = tmpDir("hw-vapid-");
  dirs.push(d);
  return d;
};
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

interface LogLine { event: string; fields: Record<string, string> }
const run = (dir: string) => {
  const lines: LogLine[] = [];
  const v = loadOrCreateVapid({ dir, log: (event, fields) => lines.push({ event, fields }) });
  return { v, lines };
};
const file = (d: string): string => join(d, "vapid.json");

test("first start creates vapid.json 0600 with 87/43 char keys; public matches private", () => {
  const d = tmp();
  const { v, lines } = run(d);
  assert.ok(v);
  assert.equal(lines.length, 0);
  assert.equal(v.publicKey.length, 87);
  assert.equal(v.privateKey.length, 43);
  assert.match(v.publicKey, /^[A-Za-z0-9_-]+$/);
  assert.match(v.privateKey, /^[A-Za-z0-9_-]+$/);
  assert.equal(statSync(file(d)).mode & 0o777, 0o600);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(v.privateKey, "base64url"));
  assert.equal(ecdh.getPublicKey().toString("base64url"), v.publicKey);
  assert.equal(Buffer.from(v.publicKey, "base64url")[0], 0x04);
});

test("a second load returns the same keys and does not rewrite the file", () => {
  const d = tmp();
  const a = run(d).v;
  const bytes = readFileSync(file(d));
  const { v: b, lines } = run(d);
  assert.deepEqual(b, a);
  assert.equal(lines.length, 0);
  assert.deepEqual(readFileSync(file(d)), bytes);
});

// the file bytes, or a marker for anything that is not a regular file (reading a FIFO would block)
const snap = (d: string): Buffer | string | undefined => {
  try {
    return lstatSync(file(d)).isFile() ? readFileSync(file(d)) : "special";
  } catch {
    return undefined;
  }
};
const refused = (name: string, setup: (d: string) => void): void => {
  test(`${name}: undefined, one fixed-reason line, file untouched`, () => {
    const d = tmp();
    setup(d);
    const before = snap(d);
    const { v, lines } = run(d);
    assert.equal(v, undefined);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].event, "vapid_file_ignored");
    assert.ok(/^[a-z ]+$/.test(lines[0].fields.reason ?? ""), "fixed reason");
    assert.equal(JSON.stringify(lines).includes("SECRETKEY"), false);
    const after = snap(d);
    assert.deepEqual(after, before);
  });
};
refused("corrupt json", (d) => writeFileSync(file(d), "{SECRETKEY"));
refused("wrong shape", (d) => writeFileSync(file(d), "[]"));
refused("short key", (d) => writeFileSync(file(d), JSON.stringify({ v: 1, publicKey: "SECRETKEY", privateKey: "x" })));
refused("symlink", (d) => {
  writeFileSync(join(d, "real"), "{}");
  symlinkSync(join(d, "real"), file(d));
});
refused("FIFO", (d) => void spawnSync("mkfifo", [file(d)]));
refused("oversize", (d) => writeFileSync(file(d), "x".repeat(8 * 1024)));
refused("right lengths but the public key does not match the private key", (d) => {
  const a = run(tmp()).v!;
  const b = run(tmp()).v!;
  writeFileSync(file(d), JSON.stringify({ v: 1, publicKey: a.publicKey, privateKey: b.privateKey }));
});
