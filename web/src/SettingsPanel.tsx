// The settings panel: a fixed overlay over the current view (a side panel on a desktop, a full-screen sheet on a phone), rendered OUTSIDE .shell, which is
// inert while the panel is open. It is not a route; terminals, streams and control leases underneath stay as they are. A list of settings, so a later
// setting is one more row. A palette choice applies at once (optimistic) and is saved on the server; the status line says "Saved" or why not.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { ALERT_DELAY_IDS, PALETTE_IDS, PALETTES, type AlertDelayId, type PaletteId } from "../../src/shared/settings.ts";
import { usageHref } from "./route.ts";
import { closePanel, closePanelThen, handlePanelKey, takePanelSection } from "./panelstate.ts";
import { alertDelay, palette, setAlertDelay, setPalette, settingsStatus } from "./settingsstore.ts";
import { push } from "./pushstore.ts";
import { delayLabel, pushRowView } from "./pushview.ts";
import { setTermText, setUiText, TERM_TEXT_IDS, termText, UI_TEXT_IDS, uiText } from "./textsize.ts";
import { TERM_TEXT_LABELS, TEXT_NOTES, UI_TEXT_LABELS } from "./textview.ts";
import { BackgroundControl } from "./BackgroundControl.tsx";
import { ChipGroup } from "./ChipGroup.tsx";
import { DiagnosticsTab } from "./DiagnosticsTab.tsx";
import { AskAlertControl, ResultAlertControl } from "./DecisionAlertControl.tsx";
import { OwnerControl } from "./OwnerControl.tsx";
import { ANIM_LABELS, ANIM_LEVELS, animLevel, DRAWER_TAB_LABELS, DRAWER_TABS, drawerTabPref, LONG_MESSAGES, LONG_MESSAGES_LABELS, longMessages, READ_MODE_LABELS, READ_MODES, readMode, setAnimLevel, setDrawerTabPref, setLongMessages, setReadMode } from "./room/convprefs.ts";
import { SettingsModelChoice, SettingsProviders } from "./providers/SettingsRows.tsx";
import { QuickRepliesEditor } from "./QuickRepliesEditor.tsx";
import { flushQuick } from "./quickreplies.ts";
import { AlertPreview, QuietHoursControl, SnoozeControl } from "./SnoozeControls.tsx";
import { QuotaGuardControl } from "./QuotaGuardControl.tsx";
import { UsageAlertControl } from "./UsageAlertControl.tsx";
import { AgentsTab } from "./agents/AgentsTab.tsx";
import { layoutTab, nextTab, TABS, tabFor, type TabId } from "./settingstabs.ts";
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

/** The Quota tab's one-line link to the page that now holds the readouts. The panel is a history marker, not a route: close it (history pop) FIRST, then set the hash, or Back would land on an empty marker. */
function UsagePageLink() {
  return (
    <p class="usage-link-row">
      <a class="usage-page-link" data-testid="settings-usage-link" href={usageHref()} onClick={(e) => { e.preventDefault(); closePanelThen(() => { location.hash = usageHref(); }); }}>Usage &amp; budget</a>
      <span class="usage-small"> shows the quotas, today's spend and the monthly limits.</span>
    </p>
  );
}

/** The alert delay: a radio group of chips (one server setting for all devices). Arrow keys move and select like the palette group. */
export function DelayControl() {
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

/** How an agent's drawer opens and how much of its conversation shows: this DEVICE only [lc85 D7]. */
function DrawerTabControl() {
  const tab = useSignal(drawerTabPref);
  return <ChipGroup ids={DRAWER_TABS} labels={DRAWER_TAB_LABELS} current={tab} onChoose={setDrawerTabPref} label="Agent drawer opens on" testPrefix="pref-drawer-tab" />;
}
function ReadModeControl() {
  const mode = useSignal(readMode);
  return (
    <div class="delay-control">
      <ChipGroup ids={READ_MODES} labels={READ_MODE_LABELS} current={mode} onChoose={setReadMode} label="Conversation detail" testPrefix="pref-read-mode" />
      <p class="delay-note">Clean counts tool calls, Detailed also names them, Technical opens everything. Messages are never hidden.</p>
    </div>
  );
}

function LongMessagesControl() {
  const long = useSignal(longMessages);
  return (
    <div class="delay-control">
      <ChipGroup ids={LONG_MESSAGES} labels={LONG_MESSAGES_LABELS} current={long} onChoose={setLongMessages} label="Long messages start" testPrefix="pref-long" />
      <p class="delay-note">Whether a long message opens in full. Show all and Show less still work.</p>
    </div>
  );
}
function AnimControl() {
  const anim = useSignal(animLevel);
  return (
    <div class="delay-control">
      <ChipGroup ids={ANIM_LEVELS} labels={ANIM_LABELS} current={anim} onChoose={setAnimLevel} label="Robot animation" testPrefix="pref-anim" />
      <p class="delay-note">Calm: only robots that work or wait for you move. Your system's reduced motion setting always wins. This device only.</p>
    </div>
  );
}

/** Alerts for the lead agent on THIS device. The handlers call push.enable()/disable() directly: iOS only shows the permission prompt inside the tap itself. */
export function NotificationsControl() {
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
  { id: "you", title: "Your profile", rows: [{ id: "owner", title: "Name and picture", Control: OwnerControl }] },
  { id: "appearance", title: "Appearance", rows: [{ id: "palette", title: "Color palette", Control: PaletteControl }, { id: "anim", title: "Robot animation", Control: AnimControl }] },
  { id: "text", title: "Text size", rows: [{ id: "ui", title: "Interface text", Control: InterfaceTextControl }, { id: "term", title: "Terminal text (single and zoom view)", Control: TerminalTextControl }] },
  { id: "notifications", title: "Notifications", rows: [{ id: "push", title: "Alerts for the lead agent", Control: NotificationsControl }, { id: "snooze", title: "Snooze alerts", Control: SnoozeControl }, { id: "ask-alert", title: "Alert when the lead asks a question", Control: AskAlertControl }, { id: "result-alert", title: "Alert when a result needs approval", Control: ResultAlertControl }, { id: "delay", title: "Wait before alerting", Control: DelayControl }, { id: "usage-alert", title: "Alert when a usage limit is nearly used up", Control: UsageAlertControl }, { id: "quota-guard", title: "Pause agents near the quota limit", Control: QuotaGuardControl }, { id: "quiet", title: "Quiet hours", Control: QuietHoursControl }, { id: "preview", title: "What happens next", Control: AlertPreview }] },
  { id: "background", title: "Background", rows: [{ id: "bg", title: "Behind the terminals", Control: BackgroundControl }] },
  { id: "conversation", title: "Agent drawer", rows: [{ id: "drawer-tab", title: "Opens on", Control: DrawerTabControl }, { id: "read-mode", title: "Conversation detail", Control: ReadModeControl }, { id: "long", title: "Long messages", Control: LongMessagesControl }] },
  { id: "quickreplies", title: "Quick replies", rows: [{ id: "list", title: "Chips in the reply box", Control: QuickRepliesEditor }] },
  { id: "usage", title: "Usage", rows: [{ id: "page", title: "Quotas, today and limits", Control: UsagePageLink }] }, // the guard and the alert rows join this tab through ROW_TAB (settingstabs.ts)
  { id: "providers", title: "Providers & models", rows: [{ id: "default-model", title: "Default model", Control: SettingsModelChoice }, { id: "providers", title: "Providers", Control: SettingsProviders }] },
  { id: "integrations", title: "Integrations", rows: [{ id: "agents", title: "Assistants", Control: AgentsTab }] },
  { id: "diagnostics", title: "System health", rows: [{ id: "status", title: "Status", Control: DiagnosticsTab }] },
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
    const asked = want === undefined ? null : root.current?.querySelector<HTMLElement>(`[data-section="${want}"] [data-first-focus]`); // e.g. Edit profile: the avatar, not the palette
    (asked ?? root.current?.querySelector<HTMLElement>('[role="tabpanel"] [role="radio"][aria-checked="true"]') ?? tabBtns.current.get(first.tab))?.focus({ preventScroll: want !== undefined });
    if (want !== undefined) root.current?.querySelector<HTMLElement>(`[data-section="${want}"]`)?.scrollIntoView({ block: "start" });
  }, []);
  useLayoutEffect(() => () => flushQuick(), []); // the panel closing (Esc, Close, navigation alike) sends a pending quick-reply change at once
  useLayoutEffect(() => { // synchronous: a key pressed the moment the panel shows must already work. Escape closes the panel wherever the focus is (the background is inert, so it may sit on <body>)
    const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as Element | null)?.closest?.(".mp")) handlePanelKey(e); }; // the model picker's Escape goes one step back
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
