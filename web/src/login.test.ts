// [af2 A6-4] The login page's line about alerts, rendered as a vnode tree (.tsx compiled by rolldown, `preact/hooks` inert).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "rolldown/utils";

const HOOKS = "data:text/javascript,export const useState=(v)=>[v,()=>{}];export const useEffect=()=>{}";
registerHooks({
  resolve(spec, context, next) {
    return spec === "preact/hooks" && context.parentURL?.endsWith("/Login.tsx") ? { url: HOOKS, shortCircuit: true } : next(spec, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", source: transformSync(fileURLToPath(url), readFileSync(new URL(url), "utf8"), { jsx: { runtime: "automatic", importSource: "preact" } }).code, shortCircuit: true };
  },
});
const { Login } = await import("./Login.tsx");

const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join(" ") : typeof n === "string" ? n : typeof n === "object" && n !== null ? text((n as { props: { children?: unknown } }).props.children) : "";
const LINE = /Alerts on this device were turned off\./;

test("[af2 A6-4] the login page says that alerts on this device were turned off, only when they were", () => {
  assert.match(text(Login({ onLogin() {}, alertsOff: true })), LINE);
  assert.match(text(Login({ onLogin() {}, alertsOff: true, after: "unreached" })), LINE);
  assert.doesNotMatch(text(Login({ onLogin() {}, alertsOff: false, after: "unreached" })), LINE);
  assert.doesNotMatch(text(Login({ onLogin() {} })), LINE);
  assert.doesNotMatch(text(Login({ onLogin() {}, alertsOff: true, after: "saved" })), LINE, "a clean logout is what the owner asked for");
});

test("[w114e39fb-f6] the login page says plainly what became of turning Integrations off", () => {
  const page = (p: object) => text(Login({ onLogin() {}, ...p }));
  assert.match(page({ after: "agents_on", agentsAsked: true, alertsOff: true }), /All browsers are logged out, but turning off Integrations failed\. Assistants may still be able to connect\./);
  assert.doesNotMatch(page({ after: "agents_on", agentsAsked: true, alertsOff: true }), LINE, "the logout itself went through");
  assert.match(page({ after: "expired", agentsAsked: true }), /Integrations was not turned off\./);
  for (const after of ["unsaved", "unreached"]) assert.match(page({ after, agentsAsked: true }), /It is not known whether Integrations was turned off\./, after);
  for (const p of [{ after: "saved", agentsAsked: true }, { after: "unreached" }, { after: "expired", agentsAsked: false }]) assert.doesNotMatch(page(p), /Integrations/, JSON.stringify(p));
});
