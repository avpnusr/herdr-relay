// w114e39fb-m2: the consent page (design 12.5; R67; W16). Its own HTML, script and style, served with a policy
// of its own: no inline code, no form post (the script sends the decision to this origin and then navigates),
// so the Relay cookie and CSP settings stay as they are. Every value is escaped text.
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
const text = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

export const PAGE_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const page = (body: string, script: boolean): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Herdr Relay sign-in</title>
<link rel="stylesheet" href="/oauth/consent.css">
</head>
<body>
<main>
${body}
</main>
${script ? "<script src=\"/oauth/consent.js\" defer></script>\n" : ""}</body>
</html>
`;

export const errorPage = (message: string): string => page(`<h1>Sign-in not possible</h1>\n<p>${text(message)}</p>`, false);

export interface ConsentView {
  readonly label: string;
  readonly redirectHost: string;
  readonly sessionCount: number;
  readonly scopes: readonly string[];
  readonly nonce: string;
}

export const consentPage = (v: ConsentView): string => page(`<h1>Connect an assistant?</h1>
<p>The name below was typed when the assistant was registered. It proves nothing about who is asking.</p>
<dl>
<dt>Name</dt><dd>${text(v.label)}</dd>
<dt>Sends you back to</dt><dd>${text(v.redirectHost)}</dd>
<dt>Asks for</dt><dd>${text(v.scopes.join(", ") || "nothing")}</dd>
<dt>Sessions it may use</dt><dd>${v.sessionCount}. Their names are shown after your login token.</dd>
</dl>
<div data-named></div>
<p>Every assignment it sends still waits for your approval. Allow this only if you started it yourself just now.</p>
<form data-nonce="${text(v.nonce)}">
<label for="token">Login token</label>
<input id="token" name="token" type="password" autocomplete="off" required>
<button type="submit">Continue</button>
<p role="status" aria-live="polite"></p>
<button type="button" data-deny>Deny</button>
</form>`, true);

export const CONSENT_JS = `const form = document.querySelector("form");
const note = document.querySelector("[role=status]");
const field = form.elements.token;
let checked = false;
function add(parent, tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}
function show(answer) {
  const named = document.querySelector("[data-named]");
  add(named, "p", "Acts as " + answer.integration);
  add(named, "h2", "Sessions and rights");
  const list = add(named, "ul", "");
  for (const s of answer.sessions) add(list, "li", s.name + ": " + s.scopes.join(", "));
  if (answer.sessions.length === 0) add(list, "li", "none");
  checked = true;
  field.required = false;
  field.hidden = true;
  field.labels[0].hidden = true;
  form.querySelector("[type=submit]").textContent = "Allow";
}
async function send(decision) {
  const token = decision === "approve" ? field.value : "";
  field.value = "";
  let answer = {};
  let ok = false;
  try {
    const r = await fetch(location.pathname, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, nonce: form.dataset.nonce, token }),
    });
    ok = r.ok;
    answer = await r.json();
  } catch {}
  if (ok && answer.location) { location.assign(answer.location); return; }
  if (answer.nonce) form.dataset.nonce = answer.nonce;
  if (ok && answer.sessions && !checked) { show(answer); note.textContent = "Check what it may do, then allow it."; return; }
  note.textContent = answer.message || "This did not work. Start again from your assistant.";
}
form.addEventListener("submit", (event) => { event.preventDefault(); send("approve"); });
document.querySelector("[data-deny]").addEventListener("click", () => send("deny"));
`;

export const CONSENT_CSS = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; padding: 1rem; }
main { max-width: 32rem; margin: 0 auto; }
dt { font-weight: 600; margin-top: 0.5rem; }
dd { margin: 0; overflow-wrap: anywhere; }
label { display: block; margin-bottom: 0.25rem; }
input, button { font: inherit; box-sizing: border-box; width: 100%; min-height: 2.75rem; margin-bottom: 0.75rem; }
button[data-deny] { margin-top: 1rem; }
[hidden] { display: none !important; }
`;
