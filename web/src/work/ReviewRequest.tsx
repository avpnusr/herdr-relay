// "Request review" [lc98-f9 R37]. No reviewer is sent at first: the server knows the one that is set. Only when it answers `member` is one chosen here.
import { useEffect, useRef, useState } from "preact/hooks";
import { Button } from "../ui/Button.tsx";
import { useSignal } from "../useSignal.ts";
import { useRead } from "./useRead.ts";
import { forgetWrite, submitWork, workWrites } from "./workclient.ts";
import { readText, reviewerChoices, writeText } from "./workmap.ts";

/** `needed`: nothing has been asked for the newest revision. It stays mounted when that ends, so that what was asked is still said [lc98-f11]. */
export function ReviewRequest({ session, id, author, needed, rev, digest }: { session: string; id: string; author: string; needed: boolean; rev?: number; digest?: string }) {
  const intent = `review:${session}:${id}`;
  const write = useSignal(workWrites).get(intent);
  const [choose, setChoose] = useState(false);
  const [to, setTo] = useState("");
  const team = useRead(choose ? { t: "work.members", session } : undefined);
  const choices = team.data === undefined ? [] : reviewerChoices(team.data, author);
  const pick = choices.find((c) => c.key === to)?.key ?? choices[0]?.key;
  useEffect(() => { if (write?.phase === "refused" && write.code === "member") setChoose(true); }, [write?.phase, write?.code]);
  const forget = () => { if (workWrites.get().get(intent)?.phase !== "sending") forgetWrite(intent); };
  useEffect(() => forget, [intent]);
  const was = useRef(needed);
  useEffect(() => { if (needed && !was.current) forget(); was.current = needed; }, [needed]); // a later revision asks anew
  const done = write?.phase === "ok";
  const said = done ? "Review requested." : writeText(write);
  const send = () => submitWork(intent, {
    t: "review.request", session, a: id,
    ...(rev !== undefined && digest !== undefined ? { rev, digest } : {}),
    ...(choose && pick !== undefined ? { to: pick } : {}),
  });
  if (!needed) return done ? <p class="w-note" role="status" data-testid="review-said">{said}</p> : null;
  return (
    <div class="w-review-ask" data-testid="review-ask">
      {choose && !done && (team.data === undefined ? <p class="w-note" role="status">{team.error === undefined ? "Reading the team…" : readText(team.error)}</p>
        : choices.length === 0 ? <p class="w-note">Nobody else in the team can review this right now.</p> : (
          <label class="w-field">
            Reviewer
            <select data-testid="review-reviewer" value={pick ?? ""} onChange={(e) => setTo((e.currentTarget as HTMLSelectElement).value)}>
              {choices.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
            </select>
          </label>
        ))}
      <div class="w-acts"><Button size="sm" data-testid="review-request" disabled={write?.phase === "sending" || done || (choose && pick === undefined)} onClick={send}>{write?.phase === "sending" ? "Asking…" : "Request review"}</Button></div>
      {said !== undefined && <p class="w-note" role="status" data-testid="review-said" dir="auto">{said}</p>}
    </div>
  );
}
