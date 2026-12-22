// lc67 d6a/fx3: pure layout stability state machine (10 s batching, frozen flag, applyNow; no mode hysteresis).
export interface LayoutState {
  shown: string[]; // card ids in displayed order
  shownAt: number;
}
export interface Step { state: LayoutState; pending: number }

const BATCH_MS = 10_000;

const makeState = (shown: string[], shownAt: number): LayoutState => ({ shown, shownAt });

// Longest strictly increasing subsequence length (patience sorting, O(n log n)).
const lisLength = (seq: readonly number[]): number => {
  const tails: number[] = [];
  for (const x of seq) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
};

const isState = (p: LayoutState | undefined): p is LayoutState =>
  p !== undefined && p !== null && typeof p === "object" && Array.isArray(p.shown);

/** One layout tick: apply the computed order only when not frozen and >= 10 s since the last move. */
export function stepLayout(
  prev: LayoutState | undefined,
  computed: { ids: string[]; mode?: "active" | "calm" },
  o: { frozen: boolean; now: number },
): Step {
  const ids: string[] = Array.isArray(computed?.ids) ? [...computed.ids] : [];
  const frozen = o?.frozen === true;
  const now = typeof o?.now === "number" ? o.now : 0;
  // an empty state has nothing to hold: the first ids (data arriving after an empty first render) are the first data and settle at once [lc67 FX6]
  if (!isState(prev) || (prev.shown.length === 0 && ids.length > 0)) return { state: makeState(ids, now), pending: 0 };
  const prevShown = [...prev.shown];
  if (prevShown.length === ids.length && prevShown.every((id, i) => id === ids[i])) {
    return { state: makeState(prevShown, prev.shownAt), pending: 0 };
  }
  const computedSet = new Set(ids);
  const prevSet = new Set(prevShown);
  // N1: added/removed ids are applied at once by the view (displayOrder); pending = minimal moved survivors (LIS)
  const pos = new Map<string, number>();
  for (const id of prevShown) if (computedSet.has(id) && !pos.has(id)) pos.set(id, pos.size);
  const seq: number[] = [];
  for (const id of ids) {
    const at = pos.get(id);
    if (at !== undefined) seq.push(at);
  }
  // FX3b: section-tagged ids ("n:<pane>" / "r:<pane>"): a pane that changes section is one removed + one added id,
  // which displayOrder still shows in the old section while frozen; count each such pane once.
  const paneOf = (id: string): string | undefined =>
    id.startsWith("n:") || id.startsWith("r:") ? id.slice(2) : undefined;
  const removedPanes = new Set<string>();
  for (const id of prevShown) {
    if (computedSet.has(id)) continue;
    const pane = paneOf(id);
    if (pane !== undefined) removedPanes.add(pane);
  }
  const addedPanes = new Set<string>();
  for (const id of ids) {
    if (prevSet.has(id)) continue;
    const pane = paneOf(id);
    if (pane !== undefined) addedPanes.add(pane);
  }
  let sectionMoves = 0;
  for (const pane of removedPanes) if (addedPanes.has(pane)) sectionMoves++;
  const pending = seq.length - lisLength(seq) + sectionMoves;
  if (frozen || now - prev.shownAt < BATCH_MS) {
    return { state: makeState(prevShown, prev.shownAt), pending };
  }
  return { state: makeState(ids, now), pending: 0 };
}

/** The "N updates" pill: force the pending layout now. */
export function applyNow(
  prev: LayoutState | undefined,
  computed: { ids: string[]; mode?: "active" | "calm" },
  now: number,
): LayoutState {
  const ids: string[] = Array.isArray(computed?.ids) ? [...computed.ids] : [];
  if (!isState(prev)) return makeState(ids, now);
  return makeState(ids, now);
}
