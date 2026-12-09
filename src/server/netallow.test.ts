// [lc35] T11 rows: the allowlist matcher. Every row fails on the pre-T11 code (the
// module does not exist). The TEST-NET ranges (203.0.113/24 etc.) are REFUSED by design
// (the T11-fix m1 range table); the genuinely public literals 8.8.8.8 / 1.1.1.1 /
// 2606:4700:4700::1111 stand in for public addresses (nothing is ever CONNECTED).
import test from "node:test";
import assert from "node:assert/strict";
import type { NetworkInterfaceInfo } from "node:os";
import { filterResolved, isPublicAddress, matchAllow, normaliseHost, ownAddresses } from "./netallow.ts";
import type { AllowEntry } from "./containersconfig.ts";

const entry = (host: string, ports: number[] = [443], allowPrivate = false, proto: "tls" | "ssh" = "tls"): AllowEntry => ({ host, ports, allowPrivate, proto });

test("T11 normaliseHost: lowercase + one trailing dot; every IP form, IDN and malformed shape refuses", () => {
  assert.equal(normaliseHost("API.Anthropic.com."), "api.anthropic.com");
  assert.equal(normaliseHost("ssh.github.com"), "ssh.github.com");
  assert.equal(normaliseHost("a.b.example.com"), "a.b.example.com");
  for (const bad of ["127.1", "0x7f.1", "2130706433", "017700000001", "1.2.3.4", "[::1]", "::1", "a..b", "-a.com", "a-.com", "xn--p1ai", "münchen.de", "a.com..", "a b.com", "a.com\u0000", `a.${"b".repeat(64)}.com`, `${"a".repeat(64)}.com`, "a".repeat(254), "", ".a.com", "a..", "0x7f000001", "0x7f.0x0.0x0.0x1", "0X7f.1", "\u212Aelvin.de", "a.\u212Aom"]) { // [T11-fix m2] the hex labels glibc inet_aton reads, and the non-ASCII that toLowerCase would fold to 'k'
    assert.equal(normaliseHost(bad), undefined, `${JSON.stringify(bad)} must refuse`);
  }
  // a 253-char name with sane labels passes; a 64-char label refuses (covered above)
  assert.equal(normaliseHost(`${"a".repeat(60)}.${"b".repeat(60)}.com`), `${"a".repeat(60)}.${"b".repeat(60)}.com`);
});

test("T11 matchAllow: exact only matches exact; the wildcard suffix on a LABEL boundary; the port must be listed; normalised before matching", () => {
  const list = [entry("github.com", [443]), entry("*.example.com", [443, 8443]), entry("api.anthropic.com", [443]), entry("ssh.github.com", [443], false, "ssh")];
  // exact only: neither a subdomain nor a superstring matches
  assert.equal(matchAllow(list, "github.com", 443).ok, true);
  assert.equal(matchAllow(list, "evil.github.com", 443).ok, false);
  assert.equal(matchAllow(list, "notgithub.com", 443).ok, false);
  // the wildcard: label-boundary suffix only; the suffix itself and the superstring never
  assert.equal(matchAllow(list, "a.example.com", 443).ok, true);
  assert.equal(matchAllow(list, "a.b.example.com", 8443).ok, false, "[T11-fix m3] a wildcard matches ONE label only, never a.b.example.com");
  assert.equal(matchAllow(list, "example.com", 443).ok, false, "the suffix itself does not match");
  assert.equal(matchAllow(list, "badexample.com", 443).ok, false);
  assert.equal(matchAllow(list, "example.com.evil.net", 443).ok, false);
  assert.equal(matchAllow(list, "x.example.com.evil.net", 443).ok, false, "the suffix must be at the END (a mid-string suffix never matches)");
  // the port must be listed
  assert.equal(matchAllow(list, "github.com", 22).ok, false);
  assert.deepEqual(matchAllow(list, "github.com", 22).why, "host", "the port miss answers host (the entry exists, this port is not listed)");
  assert.equal(matchAllow(list, "api.anthropic.com", 22).ok, false, "github.com:22 refused when only 443 is listed");
  // case + the trailing dot normalise BEFORE matching
  assert.equal(matchAllow(list, "GitHub.com.", 443).ok, true);
  assert.equal(matchAllow(list, "A.Example.COM.", 8443).ok, true);
  // a name that refuses normalisation answers why name
  assert.deepEqual(matchAllow(list, "1.2.3.4", 443), { ok: false, why: "name" });
  assert.deepEqual(matchAllow(list, "127.1", 443), { ok: false, why: "name" });
  // a bad port answers why port
  assert.deepEqual(matchAllow(list, "github.com", 0), { ok: false, why: "port" });
  assert.deepEqual(matchAllow(list, "github.com", 99999), { ok: false, why: "port" });
  // a hand-built entry with a USER-HOSTING suffix (T1 refuses the CONFIG, not the matcher):
  // the matcher still matches only by rule
  const hostile = [entry("*.co.uk", [443])];
  assert.equal(matchAllow(hostile, "a.co.uk", 443).ok, true, "the matcher matches by rule");
  assert.equal(matchAllow(hostile, "co.uk", 443).ok, false);
  assert.equal(matchAllow(hostile, "b.c.co.uk", 443).ok, false, "[T11-fix m3] one label only: b.c.co.uk never matches *.co.uk");
});

test("T11 isPublicAddress: every private/special range refuses; public v4/v6 pass; the own addresses refuse always", () => {
  const none = new Set<string>();
  for (const priv of ["127.0.0.1", "127.255.255.255", "0.0.0.0", "0.1.2.3", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "100.127.255.255", "169.254.0.1", "169.254.169.254", "192.0.0.9", "192.0.2.7", "192.88.99.1", "198.51.100.7", "203.0.113.7", "198.18.0.1", "198.19.255.255", "224.0.0.1", "239.9.9.9", "240.0.0.1", "255.255.255.255", "::", "::1", "fc00::1", "fd12::1", "fe80::1", "febf::1", "ff02::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "::10.0.0.1", "64:ff9b::a00:1", "64:ff9b::10.0.0.1", "64:ff9b:1::1", "2001:db8::1", "2001:0::1", "2001:10::1", "2002:0101:0101::1", "100::1", "::ffff:0.0.0.1", "3ffe::1"]) {
    assert.equal(isPublicAddress(priv, none), false, `${priv} must refuse`); // [T11-fix m1] every range incl. 192.88.99/24, 198.51.100/24, 203.0.113/24, 2001:db8::/32, 2001::/23, 2002::/16, 64:ff9b:1::/48, 100::/64, ::ffff:0:0/96
  }
  // a genuinely public v4 + v6 (TEST-NET is refused by design now)
  assert.equal(isPublicAddress("8.8.8.8", none), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111", none), true);
  // every address in ownAddrs refuses, even a public-looking one - [T11-fix M1] ALSO in
  // the v6-wrapped embedded forms: the own check runs on the canonical form everywhere
  const own = new Set(["10.0.0.2", "8.8.8.8"]);
  assert.equal(isPublicAddress("10.0.0.2", own), false, "the host's wg address");
  assert.equal(isPublicAddress("8.8.8.8", own), false, "an own address refuses even when public-looking");
  assert.equal(isPublicAddress("::ffff:8.8.8.8", own), false, "[M1] the mapped form of an own v4 refuses");
  assert.equal(isPublicAddress("::8.8.8.8", own), false, "[M1] the compat form of an own v4 refuses");
  assert.equal(isPublicAddress("64:ff9b::8.8.8.8", own), false, "[M1] the NAT64 form of an own v4 refuses");
  assert.equal(isPublicAddress("1.1.1.1", own), true, "a public address NOT in own passes");
});

test("T11 filterResolved: public only; allowPrivate keeps private; own + loopback never; an empty result is []", () => {
  const own = new Set(["10.0.0.2", "8.8.8.8"]);
  const e = entry("x.example", [443], false);
  assert.deepEqual(filterResolved(["8.8.8.8", "10.0.0.5"], e, own), [], "8.8.8.8 is an OWN address here: refused; only the public non-own passes");
  const ePriv = entry("x.example", [443], true);
  assert.deepEqual(filterResolved(["1.1.1.1", "10.0.0.5"], ePriv, own), ["1.1.1.1", "10.0.0.5"], "allowPrivate keeps both");
  assert.deepEqual(filterResolved(["1.1.1.1", "127.0.0.1", "10.0.0.2", "::1", "::ffff:8.8.8.8"], ePriv, own), ["1.1.1.1"], "loopback, own and the own-mapped forms are dropped even with allowPrivate");
  assert.deepEqual(filterResolved(["10.0.0.5"], e, own), [], "an empty result is [] (the proxy refuses)");
  // a v6 with a zone stays usable (the zone is stripped for the checks)
  assert.deepEqual(filterResolved(["fe80::1%eth0"], ePriv, own), [], "a link-local with a zone refuses (link-local is never public)");
  assert.deepEqual(filterResolved(["fd12::1"], ePriv, own), ["fd12::1"], "a ULA is routable-private: allowPrivate keeps it");
  assert.deepEqual(filterResolved(["fd12::1"], e, own), [], "without allowPrivate the ULA refuses");
  assert.deepEqual(filterResolved(["224.0.0.1"], ePriv, own), [], "multicast is never private: refused even with allowPrivate");
});

test("T11 ownAddresses: v4, v6 and link-local entries from an injected interface table", () => {
  const iface = (address: string, family: "IPv4" | "IPv6"): NetworkInterfaceInfo => ({
    address, family, mac: "00:00:00:00:00:00", internal: false, cidr: address, netmask: "255.255.255.0", scopeid: family === "IPv6" ? 5 : undefined,
  }) as NetworkInterfaceInfo;
  const table = {
    lo: [iface("127.0.0.1", "IPv4"), iface("::1", "IPv6")],
    wg0: [iface("10.0.0.2", "IPv4")],
    eth0: [iface("203.0.113.9", "IPv4"), iface("fe80::1", "IPv6")],
  };
  const own = ownAddresses(table);
  assert.deepEqual([...own].sort(), ["10.0.0.2", "127.0.0.1", "203.0.113.9", "::1", "fe80::1"]);
});
