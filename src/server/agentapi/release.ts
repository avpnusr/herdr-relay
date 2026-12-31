// w114e39fb-b9: releasing results and downloading them (design 5.2, 10; A27, A30). The owner releases single files of
// the request's own finished work, by version, index and hash; a client downloads only what is released, and its
// access is checked again after the bytes were read. Everything is injected; no project path is ever opened here,
// the bytes come from the blob store alone.
import { randomBytes, randomUUID } from "node:crypto";
import { ARTIFACT_ID_RE, REQUEST_ID_RE } from "../../shared/agentapi.ts";
import { carriesToken, type AgentsReleasable, type AgentsReleaseRef, type AgentsResultCode } from "../../shared/agentui.ts";
import { isDeliverName } from "../../shared/queueassign.ts";
import type { Assign } from "../../shared/queue.ts";
import { chainsOf, revisionsOf, type WorkRevision } from "../../shared/work.ts";
import { BLOB_MAX_BYTES, readBlob, readBlobHead } from "../blobstore.ts";
import { typeOf, type ArtifactDeps } from "../artifacthttp.ts";
import type { CliSession } from "../herdr/cli.ts";
import { continuityNow, type StatDir } from "./identity.ts";
import type { OwnerReleaseAnswer, OwnerReleaser } from "./ownerapi.ts";
import { callerActive, decide } from "./policy.ts";
import type { RestDownload, RestDownloadAnswer, RestDownloadInput } from "./rest.ts";
import { BUSY_RETRY_AFTER_SECONDS } from "./service.ts";
import {
  RELEASES_MAX, type AgentSession, type AgentStore, type AuditValue, type RequestRelease, type StoredRequestRecord,
  type StoreReason,
} from "./store.ts";
import { cleanWork, stateOf, type RequestWorkFacts } from "./views.ts";

/** The blob store reads synchronously; an injected reader that does not answer is given up after this. */
const READ_TIMEOUT_MS = 10_000;
/** Refusal lines per assistant and reason (as A32): one a second, 20 an hour. */
const REFUSALS_PER_HOUR = 20;
const HOUR_MS = 3_600_000;

export type BlobRead = ReturnType<typeof readBlob>;

export interface ReleaseDeps {
  readonly store: () => AgentStore;
  readonly now: () => number;
  /** Current login fingerprint (64 hex); undefined while paused. */
  readonly loginFp: () => string | undefined;
  readonly home: string;
  /** The host's own `herdr session list`, never the merged hub list. */
  readonly listed: () => readonly CliSession[];
  /** workservice `assigns` and `artifactLookup`: the same records the owner's deliverable view shows. */
  readonly assigns: (session: string) => { readonly assigns: readonly Assign[]; readonly incomplete: boolean } | undefined;
  readonly lookup: ArtifactDeps["lookup"];
  /** <home>/.local/share/herdr-webui/work */
  readonly workDir: string;
  readonly work: (session: AgentSession, assignment: string) => RequestWorkFacts | undefined;
  readonly stat?: StatDir;
  readonly uid?: number;
  /** Test seams. */
  readonly read?: (workDir: string, session: string, sha: string) => BlobRead | Promise<BlobRead>;
  readonly readTimeoutMs?: number;
  readonly head?: typeof readBlobHead;
}

export interface Releases {
  /** For createOwnerApi `release`. */
  readonly owner: Required<OwnerReleaser>;
  /** For createRestHandler `download`. */
  readonly download: RestDownload;
  /** false = this request has nothing the owner can release (`requiredAction` must not be owner_release). Reads only.
   *  Unknown (history or settings unreadable) is true: never say "nothing" without having looked. */
  readonly releasable: (record: StoredRequestRecord) => boolean;
}

const showable = (name: string): boolean => isDeliverName(name) && !carriesToken(name);
const storeCode = (reason: StoreReason): AgentsResultCode =>
  reason === "stale" ? "changed" : reason === "not_found" ? "not_found" : reason === "too_large" ? "limit"
    : reason === "write_failed" ? "write_failed" : "failed";

export function createReleases(d: ReleaseDeps): Releases {
  const store = (): AgentStore => d.store();
  /** true = written. A failed line never changes an answer. */
  const audit = (event: string, correlationId: string, fields: Record<string, AuditValue>): boolean => {
    try {
      const at = d.now();
      return store().appendAudit({ at, event, correlationId, fields }, at).ok;
    } catch { return false; }
  };
  const sessionOf = (sid: string): AgentSession | undefined => store().integrations()?.sessions.find((s) => s.sid === sid);
  /** Withdrawn by the owner but not saved (full disk, damaged record): refused until a restart or a saved withdraw. */
  const pulled = new Set<string>();
  const assistantActive = (id: string, now: number): boolean => {
    const i = store().integrations()?.integrations.find((x) => x.id === id);
    return i !== undefined && i.revokedAt === null && now < i.expiresAt;
  };
  const continuity = (sid: string) => continuityNow(sid, d.listed(), {
    store: store(), home: d.home, now: d.now,
    ...(d.stat !== undefined ? { stat: d.stat } : {}), ...(d.uid !== undefined ? { uid: d.uid } : {}),
  });

  /** The request's own work: the assignments of its chain that carry its mark and are no review, and their versions.
   *  null = none, undefined = not known (history unreadable or not fully read). */
  function ownWork(record: StoredRequestRecord, session: string): { ids: ReadonlySet<string>; revisions: WorkRevision[] } | null | undefined {
    const root = record.approval?.assignment;
    if (root === undefined) return null;
    let history: ReturnType<ReleaseDeps["assigns"]>;
    try { history = d.assigns(session); } catch { return undefined; }
    if (history === undefined) return undefined;
    const chain = chainsOf(history.assigns).find((c) => c.root === root);
    const tasks = chain?.assignments.filter((a) => a.kind !== "review") ?? [];
    const ids = new Set(tasks.filter((a) => a.ext === record.id).map((a) => a.id));
    if (!ids.has(root)) return history.incomplete && !tasks.some((a) => a.id === root) ? undefined : null;
    // every task of the chain counts for the version numbers, as in artifactLookup; only versions sealed by a marked
    // task are offered (their file list also holds what earlier tasks of the chain handed in)
    return { ids, revisions: revisionsOf(tasks).filter((r) => ids.has(r.assignmentId)) };
  }

  /** Every file of those versions that is in the blob store with its recorded size, read as it is asked for. */
  function* stored(revisions: readonly WorkRevision[], session: string): Generator<AgentsReleasable> {
    const head = d.head ?? readBlobHead;
    for (const r of revisions) {
      for (const [index, f] of r.files.entries()) {
        if (showable(f.name) && f.size <= BLOB_MAX_BYTES && head(d.workDir, session, f.sha, f.size, 0) !== undefined) {
          yield { assignment: r.assignmentId, version: r.rev, index, hash: f.sha, name: f.name, size: f.size };
        }
      }
    }
  }
  /** undefined = not known. */
  function releasableFiles(record: StoredRequestRecord, session: AgentSession): Iterable<AgentsReleasable> | undefined {
    if (session.endedAt !== null) return [];
    const own = ownWork(record, session.name);
    return own === undefined ? undefined : stored(own?.revisions ?? [], session.name);
  }

  function releasable(record: StoredRequestRecord): boolean {
    try {
      if (store().integrations() === undefined) return true;
      const session = sessionOf(record.sid);
      if (session === undefined || !assistantActive(record.integration, d.now())) return false;
      const files = releasableFiles(record, session);
      return files === undefined || !files[Symbol.iterator]().next().done;
    } catch { return true; }
  }

  // ---- owner: release and withdraw. No await: nothing can change between a check and the write ----------------

  const no = (code: AgentsResultCode): OwnerReleaseAnswer => ({ ok: false, code });

  function add(input: Parameters<NonNullable<OwnerReleaser["add"]>>[0]): OwnerReleaseAnswer {
    const now = d.now();
    if (decide(input.owner, "releaseAdd", {}, now) !== "allow") return no("bad_request");
    // off, paused or not holding the port: nothing is written (A2)
    if (d.loginFp() === undefined) return no("off");
    const record = store().request(input.requestId);
    if (record === undefined) return no("not_found");
    if (record.rev !== input.rev) return no("changed");
    const session = sessionOf(record.sid);
    if (session === undefined) return no("failed");
    if (!assistantActive(record.integration, now)) return no("changed");
    if (continuity(record.sid) !== "same") return no("not_ready");
    if (record.phase === "closed") {
      if (record.outcome !== "completed") return no("not_ready");
    } else {
      const assignment = record.approval?.assignment;
      if (assignment === undefined) return no("not_ready");
      const raw = d.work(session, assignment);
      if (raw === undefined) return no("busy");
      if (stateOf(record, cleanWork(raw)) !== "completed") return no("not_ready");
    }
    const own = ownWork(record, session.name);
    if (own === undefined) return no("busy");

    const added: RequestRelease[] = [];
    // version numbers move when an older task hands in late, so the same place can hold another file
    const out = (version: number, index: number, sha: string): boolean => [...record.releases, ...added].some((r) =>
      r.withdrawnAt === undefined && !pulled.has(r.artifactId) && r.version === version && r.index === index && r.sha256 === sha);
    for (const f of input.files as readonly AgentsReleaseRef[]) {
      const revision = own?.revisions.find((r) => r.rev === f.version);
      const hit = own !== null && own.ids.has(f.assignment) && revision !== undefined
        ? d.lookup(session.name, f.assignment, f.version, f.index) : undefined;
      if (hit === undefined || hit.sha !== f.hash) return no("changed");
      if (out(f.version, f.index, hit.sha)) continue; // already released: a second press adds nothing
      const blob = readBlob(d.workDir, session.name, hit.sha);
      if (!blob.ok || blob.data.length !== hit.size || !showable(hit.name)) return no("failed");
      added.push({
        artifactId: `art_${randomBytes(16).toString("base64url")}`, assignment: f.assignment, version: f.version,
        index: f.index, sha256: hit.sha, name: hit.name, size: hit.size, mediaType: typeOf(blob.data), releasedAt: now,
      });
    }
    if (added.length === 0) return { ok: true };
    // withdrawn ones stay on the record and count: the store takes 40 in all
    if (record.releases.length + added.length > RELEASES_MAX) return no("limit");
    const written = store().updateRequest({ ...record, rev: record.rev + 1, releases: [...record.releases, ...added] });
    if (!written.ok) return no(storeCode(written.reason));
    const correlationId = randomUUID();
    for (const r of added) {
      audit("release_added", correlationId, {
        integration: record.integration, session: record.sid, request: record.id, assignment: r.assignment,
        artifact: r.artifactId, version: r.version, via: "browser",
      });
    }
    return { ok: true };
  }

  /** Taking access away needs no live session or assistant. */
  function withdraw(input: Parameters<NonNullable<OwnerReleaser["withdraw"]>>[0]): OwnerReleaseAnswer {
    const now = d.now();
    if (decide(input.owner, "releaseWithdraw", {}, now) !== "allow") return no("bad_request");
    const record = store().request(input.requestId);
    const release = record?.releases.find((r) => r.artifactId === input.artifactId);
    if (record === undefined || release === undefined) return no("not_found");
    if (release.withdrawnAt !== undefined) return { ok: true };
    const written = store().updateRequest({
      ...record, rev: record.rev + 1,
      releases: record.releases.map((r) => r === release ? { ...r, withdrawnAt: now } : r),
    });
    if (!written.ok) {
      pulled.add(release.artifactId); // taking access away does not wait for the disk
      return no(storeCode(written.reason));
    }
    audit("release_withdrawn", randomUUID(), {
      integration: record.integration, session: record.sid, request: record.id, assignment: release.assignment,
      artifact: release.artifactId, version: release.version, via: "browser", reason: "owner",
    });
    return { ok: true };
  }

  // ---- client: download ---------------------------------------------------------------------------------------

  interface Refusal { ok: false; code: Extract<RestDownloadAnswer, { ok: false }>["code"]; reason: string; retryAfterSeconds?: number }
  type Access = { ok: true; record: StoredRequestRecord; release: RequestRelease; session: string } | Refusal;
  const refusal = (code: Refusal["code"], reason: string): Refusal => ({
    ok: false, code, reason, ...(code === "busy" ? { retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS } : {}),
  });

  /** Everything a download needs to be true, from what is recorded and on disk right now. */
  function access(input: RestDownloadInput): Access {
    const now = d.now();
    const { caller, requestId, artifactId } = input;
    const loginFp = d.loginFp();
    if (!callerActive(store(), caller, loginFp, now)) return refusal("invalid-credential", "credential");
    const record = REQUEST_ID_RE.test(requestId) ? store().request(requestId) : undefined;
    if (record === undefined || record.integration !== caller.integration) return refusal("not-found", "not_found");
    const release = record.releases.find((r) => r.artifactId === artifactId && r.withdrawnAt === undefined && !pulled.has(artifactId));
    const same = continuity(record.sid);
    const decide_ = (c: "same" | "ended" | "not_ready") => decide(caller, "downloadDeliverable",
      { store: store(), ...(loginFp !== undefined ? { loginFp } : {}), continuity: c, requestId, artifactId }, now);
    // A30: the caller's own released file in a session that only cannot be read now is "later", not "gone"
    if (same === "not_ready" && release !== undefined && decide_("same") === "allow") return refusal("busy", "session_not_ready");
    const decision = decide_(same);
    if (decision === "scope") return refusal("insufficient-scope", "scope");
    const session = sessionOf(record.sid);
    if (decision !== "allow" || release === undefined || session === undefined) return refusal("not-found", "not_found");
    return { ok: true, record, release, session: session.name };
  }

  /** When a download was last written to the audit log, per assistant and file: a loop must not rotate it away. */
  const logged = new Map<string, number>();
  const refusals = new Map<string, number[]>();
  function refuse(input: RestDownloadInput, why: Refusal): RestDownloadAnswer {
    try {
      const now = d.now();
      const key = `${input.caller.integration}|${why.reason}`;
      const times = (refusals.get(key) ?? []).filter((t) => now - t < HOUR_MS && t <= now);
      if (times.length < REFUSALS_PER_HOUR && !times.some((t) => now - t < 1_000)) {
        times.push(now);
        const record = REQUEST_ID_RE.test(input.requestId) ? store().request(input.requestId) : undefined;
        audit("download_refused", input.correlationId, {
          integration: input.caller.integration,
          // another assistant's session is not this caller's to name
          ...(record?.integration === input.caller.integration ? { session: record.sid } : {}),
          ...(REQUEST_ID_RE.test(input.requestId) ? { request: input.requestId } : {}),
          ...(ARTIFACT_ID_RE.test(input.artifactId) ? { artifact: input.artifactId } : {}),
          reason: why.reason, via: input.caller.via,
        });
      }
      refusals.set(key, times);
    } catch { /* the refusal stands */ }
    return { ok: false, code: why.code, ...(why.retryAfterSeconds !== undefined ? { retryAfterSeconds: why.retryAfterSeconds } : {}) };
  }

  /** undefined = no answer in time; a late answer or error is dropped. */
  const inTime = <T>(work: Promise<T>): Promise<T | undefined> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), d.readTimeoutMs ?? READ_TIMEOUT_MS);
    work.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
  });

  const download: RestDownload = async (input) => {
    try {
      const first = access(input);
      if (!first.ok) return refuse(input, first);
      const read = d.read ?? readBlob;
      const got = await inTime(Promise.resolve().then(() => read(d.workDir, first.session, first.release.sha256)));
      if (got === undefined) return refuse(input, refusal("busy", "read_timeout"));
      // The last step, with no await after it: revoked, switched off, withdrawn or another session sends nothing.
      const last = access(input);
      if (!last.ok) return refuse(input, last);
      // readBlob proved the bytes against the released hash, and a release never changes
      if (!got.ok) return refuse(input, refusal("result-unavailable", got.why));
      const now = d.now();
      const key = `${input.caller.integration}|${last.release.artifactId}`;
      const before = logged.get(key);
      if ((before === undefined || now - before >= HOUR_MS || before > now) && audit("deliverable_downloaded", input.correlationId, {
        integration: input.caller.integration, session: last.record.sid, request: last.record.id,
        assignment: last.release.assignment, artifact: last.release.artifactId, via: input.caller.via,
      })) logged.set(key, now);
      return { ok: true, data: got.data, mediaType: last.release.mediaType, fileName: last.release.name };
    } catch {
      return refuse(input, refusal("internal", "read_failed"));
    }
  };

  return {
    owner: {
      add,
      withdraw,
      files: ({ record, session }) => {
        if (session === undefined) return [];
        const files = releasableFiles(record, session);
        return files === undefined ? undefined : [...files];
      },
    },
    download,
    releasable,
  };
}
