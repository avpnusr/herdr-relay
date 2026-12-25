// lc98-w5: the store of handed-in files - temp dirs only, injected uid, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, truncateSync, utimesSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpDir } from "./testtmp.ts";
import { BLOB_MAX_BYTES, REVISION_FILES_MAX, SESSION_BLOBS_MAX_BYTES, ingestFile, ingestFiles, putBytes, readBlob } from "./blobstore.ts";

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

function fx() {
  const root = tmpDir("blob-");
  const work = join(root, "home", "work");
  const proj = join(root, "shop");
  mkdirSync(proj);
  const put = (rel: string, text: string | Buffer = "hello\n", base = proj): string => {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text, { mode: 0o644 });
    return p;
  };
  const blobs = join(work, "shop", "blobs");
  const listed = (): string[] => (existsSync(blobs) ? readdirSync(blobs).sort() : []);
  return { root, work, proj, put, blobs, listed, take: (p: string, o?: Parameters<typeof ingestFile>[4]) => ingestFile(work, "shop", proj, p, o) };
}
const why = (r: { ok: boolean; why?: string }): string | undefined => (r.ok ? "ok" : r.why);

test("[lc98-w5] the caps are the design's", () => {
  assert.equal(BLOB_MAX_BYTES, 8 * 1024 * 1024);
  assert.equal(SESSION_BLOBS_MAX_BYTES, 512 * 1024 * 1024);
  assert.equal(REVISION_FILES_MAX, 20);
});

test("[lc98-w5] a file is copied by its hash: 0600 in 0700 dirs, no temp left, repeatable", () => {
  const f = fx();
  const p = f.put("docs/report.md", "# done\n");
  const want = { ok: true, file: { name: "report.md", sha: sha("# done\n"), size: 7 } };
  assert.deepEqual(f.take(p), want);
  assert.deepEqual(f.take(p), want);
  assert.deepEqual(f.listed(), [want.file.sha]);
  assert.equal(readFileSync(join(f.blobs, want.file.sha), "utf8"), "# done\n");
  assert.equal(lstatSync(join(f.blobs, want.file.sha)).mode & 0o777, 0o600);
  for (const d of [f.work, join(f.work, "shop"), f.blobs]) assert.equal(lstatSync(d).mode & 0o777, 0o700, d);
  assert.equal(why(f.take(f.put("empty.txt", ""))), "ok");
});

test("[lc98-w5] outside the project is refused, also through a symlinked folder or ..", () => {
  const f = fx();
  const out = f.put("elsewhere/x.md", "x", f.root);
  assert.equal(why(f.take(out)), "outside");
  assert.equal(why(f.take(join(f.proj, "..", "elsewhere", "x.md"))), "outside");
  symlinkSync(join(f.root, "elsewhere"), join(f.proj, "link"));
  assert.equal(why(f.take(join(f.proj, "link", "x.md"))), "outside");
  assert.deepEqual(f.listed(), []);
});

test("[lc98-w5] only a regular file: a symlink, a folder, a fifo and nothing are refused", () => {
  const f = fx();
  const real = f.put("a.md");
  symlinkSync(real, join(f.proj, "l.md"));
  mkdirSync(join(f.proj, "d"));
  execFileSync("mkfifo", [join(f.proj, "pipe")]);
  assert.equal(why(f.take(join(f.proj, "l.md"))), "not_file");
  assert.equal(why(f.take(join(f.proj, "d"))), "not_file");
  assert.equal(why(f.take(join(f.proj, "pipe"))), "not_file");
  assert.equal(why(f.take(join(f.proj, "gone.md"))), "missing");
  assert.equal(why(f.take(join(f.proj, "no", "gone.md"))), "missing");
});

test("[lc98-w5] dot paths are judged on the real path; only .herdr-team/reports/ at the root passes", () => {
  const f = fx();
  assert.equal(why(f.take(f.put(".herdr-team/reports/r.md"))), "ok");
  assert.equal(why(f.take(f.put(".herdr-team/reports/shots/s.md"))), "ok");
  for (const rel of [".npmrc", ".git/config", ".herdr-team/briefs/b.md", ".herdr-team/reports/.hidden", ".herdr-team/reports/.x/y.md", "sub/.herdr-team/reports/r.md", ".herdr-team/x.md"]) {
    assert.equal(why(f.take(f.put(rel))), "dot_path", rel);
  }
  symlinkSync(join(f.proj, ".git"), join(f.proj, "docs"));
  assert.equal(why(f.take(join(f.proj, "docs", "config"))), "dot_path");
});

test("[lc98-w5] secret looking names are refused, in any case", () => {
  const f = fx();
  for (const n of ["prod.env", "X.ENV", "a.Pem", "k.KEY", "id_rsa", "ID_ed25519.pub", "auth.json", "Auth.JSON", "credentials", "Credentials.txt", "secrets.yaml", "SECRETS"]) {
    assert.equal(why(f.take(f.put(n))), "secret_name", n);
  }
  for (const n of ["env.md", "identity.md", "keys.md", "my-credentials.md"]) assert.equal(why(f.take(f.put(n))), "ok", n);
});

test("[lc98-w5] the shown name is bounded and carries no control or bidi characters", () => {
  const f = fx();
  for (const n of ["a‮gnp.md", "a\nb.md", "a\u0007.md", "x".repeat(121)]) assert.equal(why(f.take(f.put(n))), "bad_name", JSON.stringify(n));
  assert.equal(why(f.take(f.put("x".repeat(120)))), "ok");
});

test("[lc98-w5] one link, own user, not world writable, at most 8 MiB", () => {
  const f = fx();
  const a = f.put("a.md");
  linkSync(a, join(f.proj, "b.md"));
  assert.equal(why(f.take(a)), "hardlink");
  const w = f.put("w.md");
  chmodSync(w, 0o646);
  assert.equal(why(f.take(w)), "world_writable");
  assert.equal(why(f.take(f.put("mine.md"), { uid: (process.getuid?.() ?? 0) + 1 })), "foreign_owner"); // the uid of the SOURCE file
  const big = f.put("big.bin", "");
  truncateSync(big, BLOB_MAX_BYTES + 1);
  assert.equal(why(f.take(big)), "too_large");
  truncateSync(big, BLOB_MAX_BYTES);
  assert.equal(why(f.take(big)), "ok");
});

test("[lc98-w5] a file that changes while it is copied is refused and leaves nothing", () => {
  const f = fx();
  const p = f.put("a.md", "one");
  assert.equal(why(f.take(p, { step: (at) => { if (at === "copied") appendFileSync(p, "two"); } })), "changed");
  assert.equal(why(f.take(p, { step: (at) => { if (at === "copied") { writeFileSync(p, "xxxyyy"); utimesSync(p, 1000, 1000); } } })), "changed");
  assert.deepEqual(f.listed(), []);
});

test("[lc98-w5] a folder swapped for a symlink between the check and the open is caught on the open file", () => {
  const f = fx();
  const p = f.put("docs/a.md", "inside");
  f.put("secretplace/a.md", "outside", f.root);
  const r = f.take(p, { step: (at) => {
    if (at !== "open") return;
    renameSync(join(f.proj, "docs"), join(f.proj, "docs.old"));
    symlinkSync(join(f.root, "secretplace"), join(f.proj, "docs"));
  } });
  assert.equal(why(r), "outside");
  assert.deepEqual(f.listed(), []);
});

test("[lc98-w5] the session is full at 512 MiB; a file already stored still counts as stored", () => {
  const f = fx();
  const have = f.put("have.md", "have");
  assert.equal(why(f.take(have)), "ok");
  const filler = join(f.blobs, "f".repeat(64));
  writeFileSync(filler, "");
  truncateSync(filler, SESSION_BLOBS_MAX_BYTES - 4);
  assert.equal(why(f.take(f.put("new.md", "new"))), "full");
  assert.equal(why(f.take(have)), "ok");
  assert.equal(why(putBytes(f.work, "shop", Buffer.from("more"))), "full");
  assert.deepEqual(f.listed(), [sha("have"), "f".repeat(64)].sort());
});

test("[lc98-w5] the store refuses a bad session name and folders that are not private", () => {
  const f = fx();
  const p = f.put("a.md");
  for (const s of ["..", "a/b", ".x", ""]) assert.equal(why(ingestFile(f.work, s, f.proj, p)), "bad_session", JSON.stringify(s));
  assert.equal(why(f.take(p)), "ok");
  chmodSync(f.work, 0o755);
  assert.equal(why(f.take(p)), "bad_dir");
  chmodSync(f.work, 0o700);
  const away = join(f.root, "away");
  mkdirSync(away, { mode: 0o700 });
  renameSync(f.blobs, `${f.blobs}.old`);
  symlinkSync(away, f.blobs);
  assert.equal(why(f.take(p)), "bad_dir");
  assert.deepEqual(readdirSync(away), []);
});

test("[lc98-w5] putBytes and readBlob: round trip, missing, damaged", () => {
  const f = fx();
  const buf = Buffer.from("abc");
  assert.deepEqual(putBytes(f.work, "shop", buf), { ok: true, sha: sha(buf), size: 3 });
  assert.deepEqual(readBlob(f.work, "shop", sha(buf)), { ok: true, data: buf });
  assert.equal(why(readBlob(f.work, "shop", sha("nope"))), "missing");
  assert.equal(why(readBlob(f.work, "docs", sha(buf))), "missing");
  assert.equal(why(readBlob(f.work, "shop", "../" + sha(buf))), "missing");
  assert.equal(why(readBlob(f.work, "..", sha(buf))), "missing");
  const file = join(f.blobs, sha(buf));
  writeFileSync(file, "abd");
  assert.equal(why(readBlob(f.work, "shop", sha(buf))), "damaged");
  renameSync(file, `${file}.old`);
  writeFileSync(join(f.root, "copy"), "abc");
  symlinkSync(join(f.root, "copy"), file);
  assert.equal(why(readBlob(f.work, "shop", sha(buf))), "damaged", "a symlinked blob, even with the right content");
  const d = sha("dir");
  mkdirSync(join(f.blobs, d));
  assert.equal(why(readBlob(f.work, "shop", d)), "damaged");
  const h = sha("huge");
  writeFileSync(join(f.blobs, h), "");
  truncateSync(join(f.blobs, h), BLOB_MAX_BYTES + 1);
  assert.equal(why(readBlob(f.work, "shop", h)), "damaged");
  assert.equal(why(putBytes(f.work, "shop", Buffer.alloc(BLOB_MAX_BYTES + 1))), "too_large");
});

test("[lc98-w5] one hand-in: at most 20 files and never two with one name", () => {
  const f = fx();
  const many = Array.from({ length: REVISION_FILES_MAX + 1 }, (_, i) => f.put(`n/${i}.md`, `${i}`));
  assert.equal(why(ingestFiles(f.work, "shop", f.proj, many)), "too_many");
  assert.equal(why(ingestFiles(f.work, "shop", f.proj, [f.put("web/README.md", "w"), f.put("docs/README.md", "d")])), "same_name");
  assert.deepEqual(f.listed(), []);
  const two = ingestFiles(f.work, "shop", f.proj, many.slice(0, 2));
  assert.deepEqual(two, { ok: true, files: [{ name: "0.md", sha: sha("0"), size: 1 }, { name: "1.md", sha: sha("1"), size: 1 }] });
  const bad = ingestFiles(f.work, "shop", f.proj, [many[2]!, join(f.proj, "gone")]);
  assert.deepEqual(bad, { ok: false, why: "missing", index: 1 });
});
