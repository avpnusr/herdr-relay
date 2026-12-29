// [lc130-u2a] Settings → Providers & models: the same choice and rows as setup step 4.
import { closePanelThen } from "../panelstate.ts";
import { rerunSetup } from "../setup/setupstore.ts";
import { ModelChoice } from "./ModelChoice.tsx";
import { Providers } from "./Providers.tsx";
import { signInFrom } from "./signinway.tsx";

/** Settings is only there on an install that runs, so it may always keep what it has. */
export const SettingsModelChoice = () => <ModelChoice existing group="settings" />;

export const SettingsProviders = () => (
  <>
    <Providers
      items={[]} again="" recheck manage beforeSignIn={() => Promise.resolve(true)}
      open={(href) => { signInFrom.set("settings"); closePanelThen(() => { location.hash = href; }); }} // close the panel first, or Back would land on its empty history marker
    />
    {/* [lc130-u3c] the rows do not say whether a package is installed: setup's list does */}
    <div class="setup-actions" data-testid="optional-packages">
      <span>Claude Code (claude-bridge) and Ollama Cloud are optional pi packages. Install them in setup, step 4.</span>
      <button type="button" onClick={() => closePanelThen(rerunSetup)}>Open setup</button>
    </div>
  </>
);
