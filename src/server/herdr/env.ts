// herdr children get an allowlisted env only (spec: security model "Spawning herdr").
// pi-command-center's cleanEnv is a denylist and would pass secrets and HERDR_* overrides;
// the debugger confirmed HERDR_* vars in the env make the CLI hit the wrong session.
const ALLOWED = ["PATH", "HOME", "USER", "LANG", "TERM", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME"];
const PREFIXES = ["LC_"];

export function childEnv(src: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of ALLOWED) if (src[k] !== undefined) out[k] = src[k];
  for (const k of Object.keys(src)) {
    if (PREFIXES.some((p) => k.startsWith(p)) && src[k] !== undefined) out[k] = src[k];
  }
  return out;
}
