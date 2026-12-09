// [lc35] T17-fix3 (review 3): the CONTAINER UNIT helpers, shared by the runtime, the net
// units, the reconcile and the seams - a tiny module so none of them imports the whole
// runtime assembly for one function. The semantics were measured by the debugger on the
import { createHash } from "node:crypto";
// real systemd: a unit is LIVE unless its ActiveState is exactly `inactive` or `failed`
// - `activating` and `deactivating` are live (deactivating means the container can STILL
// write .git), and an exec ERROR counts as live too: keep polling / adopt, never let a
// systemctl hiccup reap a possibly-live container (review HIGH 2b).
export const activeStateIsLive = (state: string): boolean => state !== "inactive" && state !== "failed";

/** [BUG #5 fix2] the PROXY DIR key: 8 hex of sha256(instance + name) - the SAME hex as
 *  the unit suffix. Keyed by the hex, never the name: a 64-char session name would push
 *  <dataDir>/container-net/<name>/p.sock past the 100-char sun_path budget and the begin
 *  refused with a misleading why. The hex is stable and derived, so adopt/remove find
 *  the dir from the name alone. */
export const netDirHex = (instance: string, name: string): string => createHash("sha256").update(instance + name).digest("hex").slice(0, 8);

/** [BUG #7] the reach socket-path budget: the LONGEST unix socket the herdr CLI derives
 *  under the reach root is `herdr-client.sock` (18 chars with the slash; herdr.sock is
 *  11) - the debugger's real e2e `find -type s` shows exactly those two sockets in a
 *  session dir, nothing else. sun_path holds 107 usable chars; libuv silently truncates
 *  a longer path and the connect reports a bare ENOENT, so begin refuses the name first.
 *  The formula: len(dataDir) + 11 (/r/<8hex>) + 16 (/herdr/sessions/) + len(name) + 18
 *  (herdr-client.sock) <= 107 - e.g. a 35-char dataDir bounds names at 27. */
export const reachSocketPathLen = (dataDir: string, name: string): number =>
  `${dataDir}/r/0123abcd/herdr/sessions/${name}/herdr-client.sock`.length;

/** The container name of a session unit: `herdr-webui-<name>-<8 hex>.service` ->
 *  `herdr-webui-<name>-<8 hex>` (the podman container name; undefined = not our shape). */
export const ctrOf = (unit: string): string | undefined => {
  const m = /^herdr-webui-([A-Za-z0-9._-]{1,64})-([0-9a-f]{8})$/.exec(unit.replace(/\.service$/, ""));
  return m === null ? undefined : `herdr-webui-${m[1]!}-${m[2]!}`;
};
