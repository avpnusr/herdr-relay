// The main area of a tab: herdr's split layout mirrored as cells (each a PaneTerminal with a slim header), a single big pane, one zoomed pane,
// or one pane at a time with a switcher on a phone. Every decision is pure (mainstate.ts); this component applies it.
// Zoom and back are a layout change only: every pane is rendered as a child of the same grid with the same key, so a zoomed pane keeps its
// xterm instance, stream, sid and lease (Review Focus 1).
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionTree, TabNode } from "../../src/shared/protocol.ts";
import { ExtraKeys } from "./ExtraKeys.tsx";
import { applyGoLive, controlledElsewhere, effectiveFocus, extraKeyTarget, nextPhonePane, planMain, reduceControl, repin, replyKeyAllowed, replyTarget, STREAM_CAP, touch, zoomKeyAllowed, type Rect } from "./mainstate.ts";
import { extraCtrl, sendExtraKey } from "./paneio.ts";
import { paneKey, paneLabel } from "./panes.ts";
import { PaneTerminal } from "./PaneTerminal.tsx";
import { PlaceholderCell } from "./PlaceholderCell.tsx";
import { tabHref } from "./route.ts";
import { StatusPill } from "./StatusPill.tsx";
import { panelOpen } from "./panelstate.ts";
import { composerSlot, openComposer } from "./composer.ts";
import { pendingReply, phoneTarget, replyReady } from "./pendingreply.ts";
import { trees, viewState } from "./store.ts";
import { useBackground } from "./useBackground.ts";
import { useSignal } from "./useSignal.ts";

const NARROW = "(max-width: 719px)"; // the same breakpoint as the drawer in app.css

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia(query);
    const h = () => setOn(m.matches);
    h();
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, [query]);
  return on;
}

/** Places a pane: the percentages go into --x --y --w --h through the CSSOM (a style attribute would break the CSP). */
function CellFrame({ pane, rect, hidden, focused, children }: { pane: string; rect: Rect; hidden: boolean; focused: boolean; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const s = ref.current?.style;
    if (!s) return;
    s.setProperty("--x", String(rect.left));
    s.setProperty("--y", String(rect.top));
    s.setProperty("--w", String(rect.width));
    s.setProperty("--h", String(rect.height));
  }, [rect.left, rect.top, rect.width, rect.height]);
  return <div ref={ref} class={`cell${focused ? " focused" : ""}${hidden ? " hidden" : ""}`} data-testid="cell" data-pane={pane}>{children}</div>;
}

const findTab = (tree: SessionTree | undefined, tab: string): TabNode | undefined =>
  tree?.workspaces.flatMap((w) => w.tabs).find((t) => t.tabId === tab);

function Inner({ session, tab, pane }: { session: string; tab: string; pane?: string }) {
  const all = useSignal(trees);
  const ctrl = useSignal(extraCtrl);
  const narrow = useMedia(NARROW);
  const tree = all.get(session);
  const tabNode = findTab(tree, tab);
  const mainRef = useRef<HTMLDivElement>(null);
  useBackground(mainRef, session, tabNode !== undefined); // above the early return: `.main` mounts later on a cold load

  const [focused, setFocused] = useState<string | undefined>();
  const [controlled, setControlled] = useState<string | undefined>();
  const [recent, setRecent] = useState<string[]>([]); // panes remembered as live/focused, oldest first
  const [phonePane, setPhonePane] = useState<string | undefined>();
  const [notice, setNotice] = useState<string>();

  const plan = tabNode
    ? planMain({ session, tab: tabNode, zoom: pane, narrow, phonePane, controlled, recent, cap: STREAM_CAP })
    : { items: [], live: [], switcher: [], zoomed: undefined };
  const shown = plan.items.filter((i) => !i.hidden).map((i) => i.paneId);
  const effFocused = effectiveFocus({ focused, zoom: pane, herdrFocused: tabNode?.layout?.focusedPane, shown });

  // herdr's focus (and its focused pane on a phone) only seeds the FIRST choice: pin it, so a later tree push never moves the view
  // or hides a controlled pane (Review Focus 4)
  const lastRoutePane = useRef<string | undefined>(undefined);
  useEffect(() => {
    const paneIds = tabNode?.paneIds ?? [];
    const routeChanged = pane !== lastRoutePane.current;
    lastRoutePane.current = pane;
    if (narrow) setPhonePane((cur) => nextPhonePane({ phonePane: cur, routePane: pane, routeChanged, paneIds, seed: shown[0] }));
    setFocused((cur) => repin(cur, shown, effFocused)); // re-pinned when the pinned pane closed or the tab changed
  }, [narrow, shown[0], effFocused, pane, tabNode?.paneIds.join(",")]);

  const keyTarget = extraKeyTarget(plan, controlled); // a controlled pane that is not on screen gets no extra keys
  useEffect(() => { viewState.set({ focused: effFocused, controlled }); }, [effFocused, controlled]);
  useEffect(() => () => viewState.set({}), []);

  const toggleZoom = (p: string) => { location.hash = plan.zoomed === p ? tabHref(session, tab) : tabHref(session, tab, p); };

  // `z` zooms the focused pane and `r` opens its reply dialog, both only from outside a terminal under control or a text field. Listeners are kept current through a ref.
  const liveShown = plan.items.filter((i) => i.kind === "live" && !i.hidden).map((i) => i.paneId); // the cells that mount a PaneTerminal (the dialog lives inside it)
  const statusOf = (p: string) => (tree !== undefined && Object.hasOwn(tree.panes, p) ? tree.panes[p].status : undefined);
  const zoomRef = useRef({ effFocused, narrow, panes: tabNode?.paneIds.length ?? 0, toggleZoom, session, liveShown, statusOf });
  zoomRef.current = { effFocused, narrow, panes: tabNode?.paneIds.length ?? 0, toggleZoom, session, liveShown, statusOf };
  useEffect(() => {
    const keyOf = (e: KeyboardEvent) => ({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, target: e.target as Element | null });
    const onZoom = (e: KeyboardEvent) => { // bubble phase, as before (xterm swallows a `z` typed into a terminal body: the same limit it always had)
      const z = zoomRef.current;
      if (panelOpen.get()) return; // the settings panel is open: nothing behind it reacts
      if (z.effFocused === undefined || z.narrow || z.panes < 2) return;
      if (!zoomKeyAllowed(keyOf(e))) return;
      e.preventDefault();
      z.toggleZoom(z.effFocused);
    };
    // CAPTURE phase: after a click in a terminal body xterm's helper textarea has the focus and xterm stops the keydown from bubbling, so a bubble listener would never see the `r`.
    // A refused target returns before anything touches the event (the open dialog's own textarea keeps its keys).
    const onReply = (e: KeyboardEvent) => {
      if (e.isComposing) return; // an IME composition owns its keys
      const z = zoomRef.current;
      if (panelOpen.get()) return;
      if (!replyKeyAllowed(keyOf(e))) return;
      const target = replyTarget({
        focused: z.effFocused, statusOf: z.statusOf, live: z.liveShown, composerOpen: composerSlot.get() !== undefined,
        dialogOpen: document.querySelector(".backdrop, .scroll-overlay") !== null, // reply, confirm, new session, ideas dialogs and the History overlay (the settings panel returned above)
      });
      if (target === undefined) return; // not handled: the key keeps its normal meaning
      e.preventDefault(); // so the `r` is not typed into the freshly focused textarea
      e.stopPropagation(); // and xterm never also sees it
      openComposer(z.session, target);
    };
    document.addEventListener("keydown", onZoom);
    document.addEventListener("keydown", onReply, true);
    return () => { document.removeEventListener("keydown", onZoom); document.removeEventListener("keydown", onReply, true); };
  }, []);

  // A push tap: once its pane is zoomed and mounted live (the dialog lives inside it), open the Reply box once and clear the marker.
  // On a phone the pinned pane beats the zoom route (a chip tap, then a tap for the pane the route already names = no route change), so the marker's pane is pinned first.
  // It waits behind the settings panel and any dialog or the History overlay like the `r` key does; the panel signal re-runs this, an overlay that just closes does not (the marker then expires after 20 s).
  const pending = useSignal(pendingReply);
  const panel = useSignal(panelOpen);
  useEffect(() => {
    const target = phoneTarget(pending, session, tabNode?.paneIds ?? []);
    if (narrow && target !== undefined) setPhonePane(target);
    if (!replyReady(pending, session, liveShown, Date.now())) return;
    if (panelOpen.get() || document.querySelector(".backdrop, .scroll-overlay") !== null) return;
    pendingReply.set(undefined);
    openComposer(session, pending.pane);
  }, [pending, session, liveShown.join(","), panel, narrow, tabNode?.paneIds.join(",")]);

  const focus = (p: string) => { setFocused(p); setRecent((r) => (plan.live.includes(p) ? touch(r, p) : r)); };
  const goLive = (p: string) => {
    const r = applyGoLive(plan.live, recent, p, controlled);
    if (r === undefined) { setNotice("Every live pane is in use (one is under control). Release it to free a slot."); return; }
    setNotice(undefined);
    setRecent(r.recent);
    setFocused(p);
  };

  if (tabNode === undefined) return <div class="main-area"><p class="empty" role="status">This tab no longer exists.</p></div>;

  return (
    <div class={`main-area${plan.switcher.length > 0 ? " has-switcher" : ""}`} data-testid="main-area" data-zoomed={plan.zoomed ?? ""}>
      {plan.switcher.length > 0 && (
        <div class="pane-switcher" role="group" aria-label="Panes">
          {plan.switcher.map((id) => {
            const p = tree!.panes[id];
            return (
              <button key={id} type="button" class={id === effFocused ? "active" : ""} data-testid="pane-chip" data-pane={id} aria-pressed={id === effFocused}
                onClick={() => { setPhonePane(id); focus(id); }}>
                {p?.status !== undefined && <StatusPill state={p.status} />} {p ? paneLabel(p) : id}
              </button>
            );
          })}
        </div>
      )}
      {notice && <p class="banner-inline" role="status">{notice}</p>}
      <div class="main" ref={mainRef}>
        <div class="grid" data-testid="grid">
          {plan.items.map((it) => {
            const node = Object.hasOwn(tree!.panes, it.paneId) ? tree!.panes[it.paneId] : undefined;
            return (
              <CellFrame key={it.key} pane={it.paneId} rect={it.rect} hidden={it.hidden} focused={it.paneId === effFocused && plan.items.length > 1}>
                {it.kind === "placeholder" && node
                  ? <PlaceholderCell pane={node} onGoLive={() => goLive(it.paneId)} />
                  : <PaneTerminal
                      session={session} pane={it.paneId} variant={it.variant} focused={it.paneId === effFocused} hidden={it.hidden}
                      controlledElsewhere={controlledElsewhere(controlled, it.paneId)}
                      onFocus={() => focus(it.paneId)} onZoom={() => toggleZoom(it.paneId)}
                      onControlChange={(c) => setControlled((cur) => reduceControl(cur, it.paneId, c))}
                    />}
              </CellFrame>
            );
          })}
        </div>
      </div>
      <ExtraKeys
        enabled={keyTarget !== undefined} ctrl={ctrl}
        onKey={(k) => { if (keyTarget !== undefined) sendExtraKey(paneKey(session, keyTarget), k); }}
        onCtrl={() => extraCtrl.set(!extraCtrl.get())}
      />
    </div>
  );
}

/** Keyed by session and tab: switching tabs starts a fresh view (its own focus, live set and control state). */
export function MainArea(props: { session: string; tab: string; pane?: string }) {
  return <Inner key={`${props.session}/${props.tab}`} {...props} />;
}
