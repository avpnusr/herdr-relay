// The fixture's cleanup() must leave NO git-daemon behind: `git daemon` runs the real git-daemon as a child, so killing only the `git` wrapper leaked one per run.
import test from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { makeCheckout } from "./setup.fixture.ts";

const portOpen = (port: number): Promise<boolean> => new Promise((r) => { const s = connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); r(true); }); s.once("error", () => r(false)); });

test("cleanup stops the git daemon (its port is closed afterwards)", async (t) => {
  const co = await makeCheckout();
  if (!(await co.startDaemon())) { co.cleanup(); t.skip("git-daemon is not installed"); return; }
  assert.equal(await portOpen(co.port), true);
  co.cleanup();
  for (let i = 0; i < 40 && (await portOpen(co.port)); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await portOpen(co.port), false, "a git-daemon is still listening after cleanup()");
});
