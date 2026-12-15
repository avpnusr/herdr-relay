// The settings panel: a fixed overlay over the current view (a side panel on a desktop, a full-screen sheet on a phone), rendered OUTSIDE .shell, which is
// inert while the panel is open. It is not a route; terminals, streams and control leases underneath stay as they are. A list of settings, so a later
// setting is one more row. A palette choice applies at once (optimistic) and is saved on the server; the status line says "Saved" or why not.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { ALERT_DELAY_IDS, PALETTE_IDS, PALETTES, type AlertDelayId, type PaletteId } from "../../src/shared/settings.ts";
import { closePanel, handlePanelKey, takePanelSection } from "./panelstate.ts";
import { alertDelay, palette, setAlertDelay, setPalette, settingsStatus } from "./settingsstore.ts";
import { push } from "./pushstore.ts";
import { delayLabel, pushRowView } from "./pushview.ts";
import { usage } from "./store.ts";
import { claudeRows, claudeStatusText, formatAsOf, localTime, ollamaRows, ollamaStatusText, radiusRows, radiusStatusText, usd, type Row } from "./usageformat.ts";
import { setTermText, setUiText, TERM_TEXT_IDS, termText, UI_TEXT_IDS, uiText } from "./textsize.ts";
import { TERM_TEXT_LABELS, TEXT_NOTES, UI_TEXT_LABELS } from "./textview.ts";
import { BackgroundControl } from "./BackgroundControl.tsx";
import { ChipGroup } from "./ChipGroup.tsx";
import { DiagnosticsTab } from "./DiagnosticsTab.tsx";
import { QuickRepliesEditor } from "./QuickRepliesEditor.tsx";
import { flushQuick } from "./quickreplies.ts";
import { QuietHoursControl, SnoozeControl } from "./SnoozeControls.tsx";
import { QuotaGuardControl, QuotaSummaryLine } from "./QuotaGuardControl.tsx";
import { UsageAlertControl } from "./UsageAlertControl.tsx";
import { TodayUsageControl } from "./TodayUsage.tsx";
import { layoutTab, nextTab, TABS, tabFor, type TabId } from "./settingstabs.ts";
import { useNow } from "./useNow.ts";
import { useSignal } from "./useSignal.ts";

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/** The palette setting: a radio group of cards, each with a live preview that carries its own palette. Arrow keys move and select, Space/Enter select. */
function PaletteControl() {
  const current = useSignal(palette);
  const cards = useRef(new Map<PaletteId, HTMLButtonElement>());
  const choose = (id: PaletteId) => { setPalette(id); cards.current.get(id)?.focus(); };
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = PALETTE_IDS.length;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : STEP[e.key] !== undefined ? (i + STEP[e.key] + n) % n : undefined;
    if (next === undefined) return;
    e.preventDefault();
    choose(PALETTE_IDS[next]);
  };
  return (
    <div role="radiogroup" aria-label="Color palette" class="palette-group">
      {PALETTE_IDS.map((id, i) => (
        <button
          key={id} type="button" role="radio" class="palette-card" data-testid={`palette-${id}`}
          ref={(el) => { if (el) cards.current.set(id, el); else cards.current.delete(id); }}
          aria-checked={current === id ? "true" : "false"} tabIndex={current === id ? 0 : -1}
          aria-labelledby={`palette-label-${id}`} aria-describedby={`palette-note-${id}`}
          onClick={() => choose(id)} onKeyDown={(e) => onKey(e, i)}
        >
          <span class="palette-preview" data-palette={id} aria-hidden="true">
            <span class="pp-title">herdr</span>
            <span class="pp-line">$ ls</span>
            <span class="pp-accent">accent</span>
          </span>
          <span class="palette-text">
            <span id={`palette-label-${id}`} class="palette-label">{PALETTES[id].label}</span>
            <span id={`palette-note-${id}`} class="palette-note">{PALETTES[id].note}</span>
          </span>
          <span class="palette-check" aria-hidden="true">{current === id ? "✓" : ""}</span>
        </button>
      ))}
    </div>
  );
}

/** SPIKE (throwaway): one usage bar, a <progress> coloured by its level class (no style attribute), with the reset time and, for Claude, the raw reading. */
function UsageBar({ row }: { row: Row }) {
  return (
    <div class="usage-row">
      <div class="usage-row-head"><span>{row.label}</span><span class={`usage-text level-${row.level}`}>{row.text}</span></div>
      <div class="usage-bar">
        <progress class={`usage-progress level-${row.level}`} max={100} value={row.percent} aria-label={`${row.label}: ${row.text}`} />
        {row.tick !== undefined && <progress class="usage-tick" max={1} value={row.tick} aria-hidden="true" />}
      </div>
      {row.pace && <p class="usage-small">{row.pace}</p>}
      {(row.reset || row.raw !== undefined) && (
        <p class="usage-small">{row.reset}{row.resetAtMs !== undefined ? ` (${localTime(row.resetAtMs)})` : ""}{row.raw !== undefined ? ` · raw ${row.raw}` : ""}</p>
      )}
    </div>
  );
}

function ClaudeUsageControl() {
  const u = useSignal(usage).claude;
  const [now] = useNow(30_000); // the same clock as the status bar chip: a countdown, an "as of" and a reset flip while the panel stays open
  const note = claudeStatusText(u, now);
  const rows = claudeRows(u, now);
  return (
    <div class="usage-block" data-testid="usage-panel-claude">
      {rows.map((r) => <UsageBar key={r.label} row={r} />)}
      {rows.some((r) => r.tick !== undefined) && <p class="usage-small">tick = time elapsed in the window</p>}
      {u.state === "ok" && <p class="usage-small">as of {formatAsOf(now, u.updatedAt * 1000)}{u.status ? ` · ${u.status}` : ""}</p>}
      <QuotaSummaryLine source="claude" />
      {note && <p class="usage-note">{note}</p>}
    </div>
  );
}

function OllamaUsageControl() {
  const u = useSignal(usage).ollama;
  const [now] = useNow(30_000);
  const note = ollamaStatusText(u);
  return (
    <div class="usage-block" data-testid="usage-panel-ollama">
      {ollamaRows(u, now).map((r) => <UsageBar key={r.label} row={r} />)}
      {u.state === "ok" && <p class="usage-small">checked {formatAsOf(now, u.checkedAt)}{u.purchasedUsd > 0 ? ` · purchased ${usd(u.purchasedUsd)}` : ""}</p>}
      <QuotaSummaryLine source="ollama" />
      {note && <p class="usage-note">{note}</p>}
    </div>
  );
}

function RadiusUsageControl() {
  const u = useSignal(usage);
  const [now] = useNow(30_000);
  const note = radiusStatusText(u.radius, u.radiusPoll, now);
  return (
    <div class="usage-block" data-testid="usage-panel-radius">
      {radiusRows(u.radius, now).map((r) => <UsageBar key={r.label} row={r} />)}
      {u.radius !== undefined && u.radius.state !== "unconfigured" && <p class="usage-small">checked {formatAsOf(now, u.radius.checkedAt)}</p>}
      <QuotaSummaryLine source="radius" />
      {note && <p class="usage-note">{note}</p>}
    </div>
  );
}

/** The alert delay: a radio group of chips (one server setting for all devices). Arrow keys move and select like the palette group. */
function DelayControl() {
  const current = useSignal(alertDelay);
  const chips = useRef(new Map<AlertDelayId, HTMLButtonElement>());
  const choose = (id: AlertDelayId) => { setAlertDelay(id); chips.current.get(id)?.focus(); };
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = ALERT_DELAY_IDS.length;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : STEP[e.key] !== undefined ? (i + STEP[e.key] + n) % n : undefined;
    if (next === undefined) return;
    e.preventDefault();
    choose(ALERT_DELAY_IDS[next]);
  };
  return (
    <div class="delay-control">
      <div role="radiogroup" aria-label="Wait before alerting" aria-describedby="delay-note" class="delay-group">
        {ALERT_DELAY_IDS.map((id, i) => (
          <button
            key={id} type="button" role="radio" class="delay-chip" data-testid={`delay-${id}`}
            ref={(el) => { if (el) chips.current.set(id, el); else chips.current.delete(id); }}
            aria-checked={current === id ? "true" : "false"} tabIndex={current === id ? 0 : -1}
            onClick={() => choose(id)} onKeyDown={(e) => onKey(e, i)}
          >{delayLabel(id)}</button>
        ))}
      </div>
      <p id="delay-note" class="delay-note">How long the lead must stay waiting before your phone buzzes. Applies to all your devices.</p>
    </div>
  );
}

/** Text size: this DEVICE only (kept in the browser by textsize.ts). A local choice has no "Saved" line: that word means the server confirmed. */
function InterfaceTextControl() {
  const ui = useSignal(uiText);
  return (
    <div class="delay-control">
      <ChipGroup ids={UI_TEXT_IDS} labels={UI_TEXT_LABELS} current={ui} onChoose={setUiText} label="Interface text size" testPrefix="ui-text" />
      <p class="delay-note">{TEXT_NOTES.device}</p>
      <p class="delay-note">{TEXT_NOTES.fill}</p>
    </div>
  );
}
function TerminalTextControl() {
  const term = useSignal(termText);
  return (
    <div class="delay-control">
      <ChipGroup ids={TERM_TEXT_IDS} labels={TERM_TEXT_LABELS} current={term} onChoose={setTermText} label="Terminal text size" testPrefix="term-text" />
      <p class="delay-note">{TEXT_NOTES.phone}</p>
    </div>
  );
}

/** Alerts for the lead agent on THIS device. The handlers call push.enable()/disable() directly: iOS only shows the permission prompt inside the tap itself. */
function NotificationsControl() {
  const ui = useSignal(push.ui);
  useLayoutEffect(() => { void push.prepare(); }, []); // loads the registration and the key before the tap
  const v = pushRowView(ui);
  const onToggle = () => { void (v.action === "disable" ? push.disable() : push.enable()); };
  return (
    <div class="push-control">
      <p class="push-status" data-testid="push-status" role="status">{v.text}</p>
      <div class="push-actions">
        <button type="button" class="push-toggle" data-testid="push-toggle" aria-pressed={ui === "on" ? "true" : "false"} disabled={v.action === undefined} onClick={onToggle}>Alerts</button>
        {v.showTest && <button type="button" class="push-test" data-testid="push-test" onClick={() => { push.test(); }}>Send test notification</button>}
      </div>
    </div>
  );
}

/** One row per setting, grouped in sections: adding a setting adds a row here. */
const SECTIONS: { id: string; title: string; rows: { id: string; title: string; Control(): preact.JSX.Element }[] }[] = [
  { id: "appearance", title: "Appearance", rows: [{ id: "palette", title: "Color palette", Control: PaletteControl }] },
  { id: "text", title: "Text size", rows: [{ id: "ui", title: "Interface text", Control: InterfaceTextControl }, { id: "term", title: "Terminal text (single and zoom view)", Control: TerminalTextControl }] },
  { id: "notifications", title: "Notifications", rows: [{ id: "push", title: "Alerts for the lead agent", Control: NotificationsControl }, { id: "snooze", title: "Snooze alerts", Control: SnoozeControl }, { id: "delay", title: "Wait before alerting", Control: DelayControl }, { id: "usage-alert", title: "Alert when a usage limit is nearly used up", Control: UsageAlertControl }, { id: "quota-guard", title: "Pause agents near the quota limit", Control: QuotaGuardControl }, { id: "quiet", title: "Quiet hours", Control: QuietHoursControl }] },
  { id: "background", title: "Background", rows: [{ id: "bg", title: "Behind the terminals", Control: BackgroundControl }] },
  { id: "quickreplies", title: "Quick replies", rows: [{ id: "list", title: "Chips in the reply box", Control: QuickRepliesEditor }] },
  { id: "usage", title: "Usage", rows: [{ id: "claude", title: "Claude", Control: ClaudeUsageControl }, { id: "ollama", title: "Ollama", Control: OllamaUsageControl }, { id: "radius", title: "Radius", Control: RadiusUsageControl }, { id: "today", title: "Today by session", Control: TodayUsageControl }] },
  { id: "diagnostics", title: "Diagnostics", rows: [{ id: "status", title: "Status", Control: DiagnosticsTab }] },
];

export function SettingsPanel() {
  const status = useSignal(settingsStatus);
  const root = useRef<HTMLDivElement>(null);
  const tabBtns = useRef(new Map<TabId, HTMLButtonElement>());
  const [first] = useState(() => { const want = takePanelSection(); return { want, tab: tabFor(want) }; }); // a status-bar chip may ask for a section: its tab opens
  const [tab, setTab] = useState<TabId>(first.tab);
  const pick = (id: TabId) => { setTab(id); tabBtns.current.get(id)?.focus(); };
  useLayoutEffect(() => { // focus moves into the panel (the tab button when the active tab has no radio); a usage chip asked for its section: scroll there (the focus must not scroll away again)
    const want = first.want;
    (root.current?.querySelector<HTMLElement>('[role="tabpanel"] [role="radio"][aria-checked="true"]') ?? tabBtns.current.get(first.tab))?.focus({ preventScroll: want !== undefined });
    if (want !== undefined) root.current?.querySelector<HTMLElement>(`[data-section="${want}"]`)?.scrollIntoView({ block: "start" });
  }, []);
  useLayoutEffect(() => () => flushQuick(), []); // the panel closing (Esc, Close, navigation alike) sends a pending quick-reply change at once
  useLayoutEffect(() => { // synchronous: a key pressed the moment the panel shows must already work. Escape closes the panel wherever the focus is (the background is inert, so it may sit on <body>)
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") handlePanelKey(e); };
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, []);
  return (
    <div ref={root} class="settings-panel" role="dialog" aria-modal="true" aria-label="Settings" data-testid="settings-panel" onKeyDown={(e) => e.stopPropagation()}>
      <header class="settings-head">
        <h2>Settings</h2>
        <button type="button" data-testid="settings-close" onClick={closePanel}>Close</button>
      </header>
      <div class="settings-tabs" role="tablist" aria-label="Settings sections">
        {TABS.map((t) => (
          <button
            key={t.id} type="button" role="tab" id={`settings-tab-${t.id}`} data-testid={`settings-tab-${t.id}`} aria-selected={tab === t.id ? "true" : "false"} aria-controls="settings-tabpanel" tabIndex={tab === t.id ? 0 : -1}
            ref={(el) => { if (el) tabBtns.current.set(t.id, el); else tabBtns.current.delete(t.id); }}
            onClick={() => pick(t.id)} onKeyDown={(e) => { const n = nextTab(tab, e.key); if (n !== undefined) { e.preventDefault(); pick(n); } }}
          >{t.title}</button>
        ))}
      </div>
      <div class="settings-body" id="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
        {layoutTab(tab, SECTIONS).map((s) => (
          <section key={s.id} class="settings-section" aria-label={s.title} data-section={s.id}>
            <h3 class="section-head">{s.title}</h3>
            {s.rows.map((r) => (
              <div key={r.id} class="settings-row">
                <h4 class="settings-row-title">{r.title}</h4>
                <r.Control />
              </div>
            ))}
          </section>
        ))}
      </div>
      <p class="settings-status" data-testid="settings-status" role="status" data-kind={status.kind}>{status.text ?? ""}</p>
    </div>
  );
}
