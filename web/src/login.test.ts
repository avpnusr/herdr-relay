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
