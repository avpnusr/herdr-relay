import { createCipheriv, randomBytes, scryptSync, type BinaryLike, type ScryptOptions } from "node:crypto";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAD_ARCHIVE, BackupError, NEWER_ARCHIVE, openArchive, sealArchive, type Manifest, type Payload, type PayloadFile } from "./format.ts";

const PASS = Buffer.from("recognisable-passphrase-abc123");
const OTHER_PASS = Buffer.from("different-passphrase-xyz789");
const SECRET_DATA = "SECRET-ENTRY-CONTENT-XYZ";

const manifest = (over: Partial<Manifest> = {}): Manifest => ({
  version: 1,
  createdAt: "2026-12-12T10:00:00.000Z",
  withSecrets: true,
  tool: "herdr-webui-test",
  home: "/home/old",
  homeReal: "/home/old",
  configDir: "/home/old/.config/herdr-webui",
  omitted: [],
  ...over,
});

const file = (name: string, cls: PayloadFile["cls"], data: Buffer | string): PayloadFile => ({
  name,
  cls,
  data: typeof data === "string" ? Buffer.from(data) : data,
});

const payload = (files: PayloadFile[]): Payload => ({ manifest: manifest(), files });

// A scrypt spy: records that it ran and fails hard, for tests that prove the KDF never runs.
const kdfSpy = () => {
  const spy = { calls: 0, scrypt: (() => { spy.calls++; throw new Error("kdf must not run"); }) as unknown as typeof scryptSync };
  return spy;
};

// A scrypt spy that counts AND delegates to the real KDF: a positive control that
// the failure came from authentication (the KDF really ran), not from a pin check.
const kdfCounting = () => {
  const spy = {
    calls: 0,
    scrypt: ((pass: BinaryLike, salt: BinaryLike, keylen: number, options?: ScryptOptions) => {
      spy.calls++;
      return scryptSync(pass, salt, keylen, options);
    }) as unknown as typeof scryptSync,
  };
  return spy;
};

// Seals arbitrary plaintext bytes with the real v1 layout, for hand-built archives.
const sealPlain = (plain: Buffer, passphrase: Buffer): Buffer => {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
  const header = JSON.stringify({ v: 1, createdAt: "2026-12-12T10:00:00.000Z", withSecrets: true, kdf: { name: "scrypt", N: 131072, r: 8, p: 1, salt: salt.toString("base64") }, nonce: nonce.toString("base64") });
  const aad = Buffer.concat([Buffer.from("HWBAK1\n"), Buffer.from(header), Buffer.from("\n")]);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([aad, ct, cipher.getAuthTag()]);
};

// Seals an arbitrary JSON payload object (the inner plaintext) with the real v1 layout.
const sealJson = (obj: unknown, passphrase: Buffer): Buffer =>
  sealPlain(gzipSync(Buffer.from(JSON.stringify(obj), "utf8")), passphrase);

// The header line of an archive, parsed (the magic is 7 bytes, the header ends at the next newline).
const headerOf = (archive: Buffer): Record<string, unknown> =>
  JSON.parse(archive.subarray(7, archive.indexOf(0x0a, 7)).toString("utf8"));

// Replaces the header line (and optionally the magic) of an archive, keeping ciphertext and tag.
const withHeader = (archive: Buffer, header: unknown, magic = "HWBAK1\n"): Buffer =>
  Buffer.concat([Buffer.from(magic), Buffer.from(typeof header === "string" ? header : JSON.stringify(header)), Buffer.from("\n"), archive.subarray(archive.indexOf(0x0a, 7) + 1)]);

const flipByte = (archive: Buffer, pos: number): Buffer => {
  const out = Buffer.from(archive);
  out[pos] ^= 0x01;
  return out;
};

const openFails = (archive: Buffer, pass: Buffer = PASS, deps?: { scrypt: typeof scryptSync }): BackupError => {
  try {
    openArchive(archive, pass, deps);
  } catch (err) {
    assert.ok(err instanceof BackupError, `expected BackupError, got ${String(err)}`);
    return err;
  }
  assert.fail("openArchive did not throw");
};

const SEALED = sealArchive(
  payload([
    file("config/config.json", "config", '{"a":1}'),
    file("data/ideas/demo.jsonl", "data", "line one\n"),
    file("key/ollamaKeyFile", "key", Buffer.from([0, 1, 2, 253, 254, 255])),
  ]),
  PASS,
);

test("round trip is byte-equal", () => {
  const back = openArchive(SEALED, PASS);
  assert.equal(back.manifest.version, 1);
  assert.deepEqual(
    back.files.map((f) => [f.name, f.cls, f.data.toString("latin1")]),
    [
      ["config/config.json", "config", '{"a":1}'],
      ["data/ideas/demo.jsonl", "data", "line one\n"],
      ["key/ollamaKeyFile", "key", Buffer.from([0, 1, 2, 253, 254, 255]).toString("latin1")],
    ],
  );
  assert.equal(back.files[2].data.equals(Buffer.from([0, 1, 2, 253, 254, 255])), true);
});

test("8 compressible 16 MiB entries (a legal 128 MiB payload) round-trip byte-equal", () => {
  // The plaintext is JSON with base64 data (~171 MiB): a writer-accepted legal
  // payload that only fits when the reader's gunzip cap is the shared MAX_JSON cap.
  const data = Buffer.alloc(16 * 1024 * 1024, 0x61);
  const files = Array.from({ length: 8 }, (_, i) => file(`data/ideas/big${i}.jsonl`, "data", data));
  const sealed = sealArchive(payload(files), PASS);
  const back = openArchive(sealed, PASS);
  assert.equal(back.files.length, 8);
  for (const f of back.files) assert.ok(f.data.equals(data), f.name);
});

test("wrong passphrase refused with the fixed text", () => {
  const err = openFails(SEALED, OTHER_PASS);
  assert.equal(err.message, BAD_ARCHIVE);
});

test("the injected scrypt is really used on a valid archive", () => {
  const spy = kdfCounting();
  const back = openArchive(SEALED, PASS, { scrypt: spy.scrypt });
  assert.equal(spy.calls, 1);
  assert.equal(back.manifest.version, 1);
});

test("an authenticated header change, a flipped ciphertext byte and a flipped tag byte are each refused after the KDF ran once", () => {
  // the header stays valid JSON: only an authenticated value changes, so the
  // refusal can only come from the tag check, not from a pin
  const h = headerOf(SEALED);
  const headerTampered = withHeader(SEALED, { ...h, withSecrets: !h.withSecrets });
  // a whitespace-only header change: every value identical, only the bytes differ -> pure AAD proof
  const wsHeader = withHeader(SEALED, JSON.stringify(h).replace('{"v":1', '{ "v":1'));
  const ctPos = SEALED.length - 17; // last ciphertext byte (16-byte tag at the end)
  const tagPos = SEALED.length - 1;
  for (const [name, archive] of [["header value", headerTampered], ["whitespace in header", wsHeader], ["ciphertext", flipByte(SEALED, ctPos)], ["tag", flipByte(SEALED, tagPos)]] as const) {
    const spy = kdfCounting();
    const err = openFails(archive, PASS, { scrypt: spy.scrypt });
    assert.equal(err.message, BAD_ARCHIVE, name);
    assert.equal(spy.calls, 1, `${name}: the KDF must have run exactly once`);
  }
});

test("a truncated tag (file cut by 1 byte) refused", () => {
  assert.equal(openFails(SEALED.subarray(0, SEALED.length - 1)).message, BAD_ARCHIVE);
});

test("crafted headers (N=2^20, salt of 1 byte, nonce of 8 bytes, header over 1 KiB, bad JSON, bad magic) are refused before scrypt runs", () => {
  const salt = Buffer.alloc(16, 1).toString("base64");
  const nonce = Buffer.alloc(12, 2).toString("base64");
  const good = { v: 1, createdAt: "2026-12-12T10:00:00.000Z", withSecrets: true, kdf: { name: "scrypt", N: 131072, r: 8, p: 1, salt }, nonce };
  const cases: [string, Buffer][] = [
    ["N=2^20", withHeader(SEALED, { ...good, kdf: { ...good.kdf, N: 1048576 } })],
    ["salt of 1 byte", withHeader(SEALED, { ...good, kdf: { ...good.kdf, salt: Buffer.alloc(1, 3).toString("base64") } })],
    ["nonce of 8 bytes", withHeader(SEALED, { ...good, nonce: Buffer.alloc(8, 4).toString("base64") })],
    // a valid field padded so only the 1 KiB header-length check can refuse it
    ["header over 1 KiB", withHeader(SEALED, { ...good, createdAt: "x".repeat(2000) })],
    ["bad JSON", withHeader(SEALED, "{not json")],
    ["bad magic", withHeader(SEALED, good, "XXXX1\n")],
  ];
  for (const [name, archive] of cases) {
    const spy = kdfSpy();
    const err = openFails(archive, PASS, { scrypt: spy.scrypt });
    assert.equal(err.message, BAD_ARCHIVE, name);
    assert.equal(spy.calls, 0, `${name}: scrypt ran`);
  }
});

test("HWBAK2 magic says NEWER_ARCHIVE", () => {
  const err = openFails(withHeader(SEALED, "{}", "HWBAK2\n"));
  assert.equal(err.message, NEWER_ARCHIVE);
});

test("duplicate entry names refused", () => {
  // the writer refuses
  assert.throws(() => sealArchive(payload([file("config/config.json", "config", "a"), file("config/config.json", "config", "b")]), PASS), (err: unknown) => err instanceof BackupError && err.message === "duplicate entry");
  // and so does the reader on a hand-built archive with duplicates
  const err = openFails(sealJson({
    manifest: manifest(),
    files: [
      { name: "config/config.json", cls: "config", size: 1, data: Buffer.from("a").toString("base64") },
      { name: "config/config.json", cls: "config", size: 1, data: Buffer.from("b").toString("base64") },
    ],
  }, PASS));
  assert.equal(err.message, "duplicate entry");
});

test("writer refuses an entry over 16 MiB, more than 2000 entries, a total over 128 MiB (message names the cap)", () => {
  assert.throws(() => sealArchive(payload([file("data/big.jsonl", "data", Buffer.alloc(16 * 1024 * 1024 + 1, 7))]), PASS), (err: unknown) => err instanceof BackupError && err.message === "limit: entry data/big.jsonl");
  const many = Array.from({ length: 2001 }, (_, i) => file(`data/ideas/s${i}.jsonl`, "data", "x"));
  assert.throws(() => sealArchive(payload(many), PASS), (err: unknown) => err instanceof BackupError && err.message === "limit: entries");
  const blob = Buffer.alloc(15 * 1024 * 1024);
  const heavy = Array.from({ length: 9 }, (_, i) => file(`data/ideas/h${i}.jsonl`, "data", blob));
  assert.throws(() => sealArchive(payload(heavy), PASS), (err: unknown) => err instanceof BackupError && err.message === "limit: total");
});

test("writer refuses a header line over 1 KiB", () => {
  // a manifest with a 2000-char createdAt makes the header line exceed LIMITS.header
  assert.throws(
    () => sealArchive({ manifest: manifest({ createdAt: `2026-12-12T10:00:00.000Z${"x".repeat(2000)}` }), files: [] }, PASS),
    (err: unknown) => err instanceof BackupError && err.message === "limit: header",
  );
});

test("the reader refuses hand-built archives over its caps", () => {
  // more than 2000 entries
  const many = openFails(sealJson({
    manifest: manifest(),
    files: Array.from({ length: 2001 }, (_, i) => ({ name: `data/ideas/s${i}.jsonl`, cls: "data", size: 1, data: Buffer.from("x").toString("base64") })),
  }, PASS));
  assert.equal(many.message, BAD_ARCHIVE);
  // an entry whose size differs from the decoded length
  const sizeLie = openFails(sealJson({
    manifest: manifest(),
    files: [{ name: "config/config.json", cls: "config", size: 5, data: Buffer.from("a").toString("base64") }],
  }, PASS));
  assert.equal(sizeLie.message, BAD_ARCHIVE);
  // an entry over 16 MiB
  const big = openFails(sealJson({
    manifest: manifest(),
    files: [{ name: "data/big.jsonl", cls: "data", size: 16 * 1024 * 1024 + 1, data: Buffer.alloc(16 * 1024 * 1024 + 1, 7).toString("base64") }],
  }, PASS));
  assert.equal(big.message, BAD_ARCHIVE);
  // a total over 128 MiB of compressible data: 8 entries of exactly 16 MiB plus 1 byte.
  // The JSON (~179 MiB) stays under the plaintext cap, so the refusal can only come
  // from decodePayload's total check.
  const blob = Buffer.alloc(16 * 1024 * 1024, 7).toString("base64");
  const heavy = openFails(sealJson({
    manifest: manifest(),
    files: [
      ...Array.from({ length: 8 }, (_, i) => ({ name: `data/ideas/h${i}.jsonl`, cls: "data", size: 16 * 1024 * 1024, data: blob })),
      { name: "data/ideas/tail.jsonl", cls: "data", size: 1, data: Buffer.from("x").toString("base64") },
    ],
  }, PASS));
  assert.equal(heavy.message, BAD_ARCHIVE);
});

test("a decompression bomb inside valid JSON is refused by open", () => {
  // Valid JSON: without the maxOutputLength cap this archive would open, so the
  // refusal can only come from the cap (the padded twin below proves the shape is valid).
  const bombJson = Buffer.concat([Buffer.from(JSON.stringify({ manifest: manifest(), files: [] })), Buffer.alloc(200 * 1024 * 1024, 0x20)]);
  const bomb = sealPlain(gzipSync(bombJson), PASS);
  assert.ok(bomb.length < 1024 * 1024, "the bomb should be a small file");
  assert.equal(openFails(bomb).message, BAD_ARCHIVE);
  // sanity: the same payload without the padding opens fine
  const small = sealPlain(gzipSync(Buffer.from(JSON.stringify({ manifest: manifest(), files: [] }))), PASS);
  assert.equal(openArchive(small, PASS).files.length, 0);
});

test("extra and __proto__ manifest keys are dropped by the reader", () => {
  const evil = JSON.parse(JSON.stringify({ manifest: { ...manifest(), evil: "x" }, files: [] }));
  Object.defineProperty(evil.manifest, "__proto__", { value: { injected: true }, enumerable: true, configurable: true, writable: true });
  const back = openArchive(sealJson(evil, PASS), PASS);
  assert.equal("evil" in back.manifest, false);
  assert.equal(Object.getOwnPropertyNames(back.manifest).includes("__proto__"), false);
  assert.deepEqual(
    Object.keys(back.manifest).sort(),
    ["configDir", "createdAt", "home", "homeReal", "omitted", "tool", "version", "withSecrets"],
  );
});

test("header and manifest must agree on withSecrets", () => {
  // sealPlain's header says withSecrets: true, the payload's manifest says false
  const err = openFails(sealJson({ manifest: { ...manifest(), withSecrets: false }, files: [] }, PASS));
  assert.equal(err.message, BAD_ARCHIVE);
});

test("error messages never contain the passphrase or entry data", () => {
  const wrongPass = openFails(SEALED, OTHER_PASS).message;
  const tampered = openFails(flipByte(SEALED, SEALED.length - 1)).message;
  let dupSeal = "";
  try {
    sealArchive(payload([file("config/config.json", "config", SECRET_DATA), file("config/config.json", "config", SECRET_DATA)]), PASS);
  } catch (err) {
    dupSeal = String((err as Error).message);
  }
  for (const msg of [wrongPass, tampered, dupSeal]) {
    assert.ok(!msg.includes(PASS.toString()), "message leaks the passphrase");
    assert.ok(!msg.includes(SECRET_DATA), "message leaks entry data");
  }
});
