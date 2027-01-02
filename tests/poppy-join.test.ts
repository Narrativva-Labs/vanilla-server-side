import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverIdentity } from "../src/server/identity.js";
import { page as browserPage } from "./browser-fixture.js";
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { defaultRegistry } from "visitor-verdict-server";
import { createApp } from "../src/server/app.js";
import { configFromEnv } from "../src/server/config.js";
import { truncatedIp } from "../src/server/poppy-join.js";
const config = {
  measurementId: "G-TEST",
  siteOrigin: "https://shop.example",
  cookieSecret: "s".repeat(64),
  cookieDomain: "shop.example",
  poppyJoin: true,
  poppyCompanyOrigin: "https://shop.example",
  poppyEndpointOrigin: "https://tracker.shop.example",
};
const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const root = generateKeyPairSync("ec", { namedCurve: "P-256" });
const delegated = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = delegated.publicKey.export({ format: "jwk" });
const kid = createHash("sha256")
  .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
  .digest("base64url");
const iss = "https://agent.example/client.json",
  keys = "https://agent.example/keys.json";
function jwt(h: object, p: object, key: KeyObject) {
  const bytes =
    Buffer.from(JSON.stringify(h)).toString("base64url") +
    "." +
    Buffer.from(JSON.stringify(p)).toString("base64url");
  return (
    bytes +
    "." +
    sign("sha256", Buffer.from(bytes), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")
  );
}
function session(overrides: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const dlg = jwt(
    { typ: "poppy-delegation+jwt", alg: "ES256", kid: "root" },
    { iss, iat: now - 1, exp: now + 3600, jti: randomUUID(), cnf: { jwk } },
    root.privateKey,
  );
  return jwt(
    { typ: "poppy-session+jwt", alg: "ES256", kid, poppy_dlg: dlg },
    {
      iss,
      aud: config.poppyCompanyOrigin,
      sub: "user",
      sid: "session",
      jti: randomUUID(),
      iat: now,
      htm: "POST",
      htu: config.poppyEndpointOrigin + "/poppy/join/authorize",
      ...overrides,
    },
    delegated.privateKey,
  );
}
const wba = generateKeyPairSync("ed25519");
const wbaJwk = wba.publicKey.export({ format: "jwk" });
const directOp = defaultRegistry.find((o) => o.operator === "openai")!;
/** Any entry without a key directory, so /health counts only the directory of `directOp`. */
const poppyOp = defaultRegistry.find((o) => !o.directoryUrl)!;
function setup(on = true, direct = false, poppySessionDir?: string) {
  const google = vi.fn(async () => new Response(null, { status: 204 }));
  const fetcher = vi.fn(async (url: string) =>
    url === directOp.directoryUrl
      ? Response.json({ keys: [wbaJwk] })
      : url === iss
        ? Response.json({ client_id: iss, jwks_uri: keys })
        : url === keys
          ? Response.json({ keys: [{ ...root.publicKey.export({ format: "jwk" }), kid: "root" }] })
          : new Response(null, { status: 404 }),
  );
  const app = createApp(
    {
      ...config,
      poppySessionDir,
      poppyJoin: on,
      agentVerification: direct,
      trackerHost: "tracker.shop.example",
    },
    google,
    {
      registry: [
        { ...poppyOp, poppyClientId: iss, poppyJwksUri: keys },
        ...(direct ? [directOp] : []),
      ],
      fetcher,
    },
  );
  apps.push(app);
  const page = async () => {
    const r = await app.inject("/poppy/join");
    return {
      response: r,
      code: r.body.match(/name="code" value="([^"]+)"/)![1]!,
      cookie: String(r.headers["set-cookie"]).split(";")[0]!,
    };
  };
  const authorize = (code: string, extra: Record<string, string> = {}, token = session()) =>
    app.inject({
      method: "POST",
      url: "/poppy/join/authorize",
      headers: { "poppy-version": "1.0", "poppy-session": token, ...extra },
      payload: { code },
    });
  const submit = (code: string, cookie: string) =>
    app.inject({
      method: "POST",
      url: "/poppy/join",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      payload: new URLSearchParams({ code }).toString(),
    });
  return { app, google, fetcher, page, authorize, submit };
}
it("is disabled by default, validates origins and switches", async () => {
  const logs = vi.spyOn(console, "info").mockImplementation(() => {});
  const env = { GA4_MEASUREMENT_ID: "G-TEST", COOKIE_SECRET: "s".repeat(64) };
  expect(configFromEnv(env).poppyJoin).toBe(false);
  for (const extra of [
    { POPPY_JOIN: "bad" },
    { POPPY_JOIN: "on" },
    { POPPY_JOIN: "on", POPPY_COMPANY_ORIGIN: "http://shop.example" },
  ])
    expect(() => configFromEnv({ ...env, ...extra })).toThrow();
  const { app } = setup(false);
  for (const url of ["/poppy/join", "/poppy/join/authorize"])
    for (const method of ["GET", "POST"] as const)
      expect((await app.inject({ method, url })).statusCode).toBe(404);
  await app.inject({ method: "OPTIONS", url: "/poppy/unknown" });
  expect(logs).not.toHaveBeenCalled();
});
it("joins a browser and labels a later event and denied ping", async () => {
  const logs = vi.spyOn(console, "info").mockImplementation(() => {});
  const { app, page, authorize, submit, google } = setup();
  const p = await page();
  expect(p.response.statusCode).toBe(200);
  expect(p.response.headers).toMatchObject({
    "cache-control": "no-store",
    "content-security-policy": "frame-ancestors 'none'",
    "cross-origin-opener-policy": "same-origin",
  });
  expect(p.response.headers["set-cookie"]).toContain(
    "Path=/; Max-Age=60; Secure; HttpOnly; SameSite=Strict",
  );
  expect(p.response.headers["set-cookie"]).not.toContain("Domain");
  expect((await authorize(p.code)).statusCode).toBe(204);
  const joined = await submit(p.code, p.cookie);
  expect(joined.statusCode).toBe(303);
  expect(joined.headers.location).toBe(config.siteOrigin + "/");
  const cookies = joined.headers["set-cookie"] as unknown as string[];
  expect(cookies[0]).toContain(
    "Domain=shop.example; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400",
  );
  expect(cookies[1]).toContain("Max-Age=0");
  expect((await submit(p.code, p.cookie)).statusCode).toBe(400);
  const now = Date.now();
  const body = {
    name: "page_view",
    event_id: randomUUID(),
    client_id: "123.456",
    session_id: 123,
    timestamp_ms: now,
    session_started_ms: now,
    session_expires_ms: now + 1800000,
    consent: { analytics_storage: "granted" },
    params: {},
  };
  const hit = await app.inject({
    method: "POST",
    url: "/e",
    headers: { origin: config.siteOrigin, cookie: cookies[0]!.split(";")[0]! },
    payload: body,
  });
  expect(hit.statusCode).toBe(204);
  const ping = await app.inject({
    method: "POST",
    url: "/d",
    headers: { origin: config.siteOrigin, cookie: cookies[0]!.split(";")[0]! },
    payload: {
      name: "page_view",
      client_id: "3.4",
      session_id: 3,
      page_id: "456",
      hit_index: 1,
      consent: { analytics_storage: "denied" },
      params: {},
    },
  });
  expect(ping.statusCode).toBe(204);
  expect(google).toHaveBeenCalledTimes(2);
  const payload = JSON.stringify(google.mock.calls);
  expect(payload).toContain("agent_verified");
  expect(payload).toContain("poppy_session");
  const health = (await app.inject("/health")).json().poppy;
  expect(health).toMatchObject({
    joinPages: 1,
    authorizeRequests: 1,
    authorizeVerified: 1,
    joins: 1,
    sessionHits: 2,
  });
  const text = JSON.stringify(logs.mock.calls);
  expect(text).not.toContain(p.code);
  expect(text).not.toContain(p.cookie);
});
it("authorizes when cold key fetches together take longer than 1.5 s", async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  const { page, authorize, fetcher } = setup();
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url: string) => {
    await new Promise((resolve) => setTimeout(resolve, 900));
    return original(url);
  });
  const p = await page();
  expect((await authorize(p.code)).statusCode).toBe(204);
}, 10000);
it("rejects versions, missing sessions, bad request binding, audience and signature", async () => {
  const { page, authorize } = setup();
  const p = await page();
  expect((await authorize(p.code, { "poppy-version": "2.0" })).json().error).toBe(
    "version_unsupported",
  );
  for (const token of [
    "bad",
    session({ aud: config.poppyEndpointOrigin }),
    session({ htm: "GET" }),
    session({ htu: "https://wrong.example/" }),
    session({ iat: 0 }),
    session().slice(0, -8) + "aaaaaaaa",
  ]) {
    const r = await authorize(p.code, {}, token);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("invalid_session");
  }
});
it("refuses OAuth with a scope challenge and leaves the code retryable", async () => {
  const { page, authorize } = setup();
  const p = await page();
  const r = await authorize(p.code, { authorization: "Bearer token" });
  expect(r.statusCode).toBe(403);
  expect(r.headers["www-authenticate"]).toBe(
    'Bearer error="insufficient_scope", scope="poppy:browser-sign-in"',
  );
  expect((await authorize(p.code)).statusCode).toBe(204);
});
it("rejects unknown and repeated authorization; consumes code even on failed submit", async () => {
  const { page, authorize, submit } = setup();
  const p = await page();
  expect((await authorize("x".repeat(43))).json().error).toBe("invalid_request");
  expect((await authorize(p.code)).statusCode).toBe(204);
  expect((await authorize(p.code)).json().error).toBe("invalid_request");
  const bad = await submit(p.code, "__Host-poppy_join=wrong");
  expect(bad.statusCode).toBe(400);
  expect(bad.headers["set-cookie"]).toBeUndefined();
  expect((await submit(p.code, p.cookie)).statusCode).toBe(400);
  const fresh = await page();
  expect((await submit(fresh.code, fresh.cookie)).statusCode).toBe(400);
  expect((await authorize(fresh.code)).json().error).toBe("invalid_request");
});
it("expires codes and ignores unknown cookies", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { app, page, authorize, submit } = setup();
  const p = await page();
  vi.setSystemTime(Date.now() + 60001);
  expect((await authorize(p.code)).json().error).toBe("invalid_request");
  expect((await submit(p.code, p.cookie)).statusCode).toBe(400);
  expect(
    (await app.inject({ url: "/health", headers: { cookie: "vanilla_poppy=unknown" } })).json()
      .poppy.sessionHits,
  ).toBe(0);
});
it("logs unknown paths and methods without query secrets and truncates IPs", async () => {
  const logs = vi.spyOn(console, "info").mockImplementation(() => {});
  const { app } = setup();
  for (const method of ["HEAD", "OPTIONS", "GET"] as const)
    await app.inject({
      method,
      url: "/poppy/unknown?secret=hidden",
      headers: { "signature-agent": "private" },
    });
  expect(logs).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(logs.mock.calls)).not.toContain("hidden");
  expect(truncatedIp("192.0.2.128")).toBe("192.0.2.0/24");
  expect(truncatedIp("2001:db8:abcd:1234::1")).toBe("2001:db8:abcd::/48");
  expect(truncatedIp("::1")).toBe("0:0:0::/48");
});
it("enforces replay protection and expiry of joined sessions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { app, page, authorize, submit, google } = setup();
  const a = await page(),
    b = await page();
  const token = session();
  expect((await authorize(a.code, {}, token)).statusCode).toBe(204);
  expect((await authorize(b.code, {}, token)).json().error).toBe("invalid_session");
  const joined = await submit(a.code, a.cookie);
  const cookie = (joined.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  vi.setSystemTime(Date.now() + 86400001);
  const now = Date.now();
  await app.inject({
    method: "POST",
    url: "/e",
    headers: { origin: config.siteOrigin, cookie },
    payload: {
      name: "page_view",
      event_id: randomUUID(),
      client_id: "2.3",
      session_id: 3,
      timestamp_ms: now,
      session_started_ms: now,
      session_expires_ms: now + 1800000,
      consent: { analytics_storage: "granted" },
      params: {},
    },
  });
  expect(JSON.stringify(google.mock.calls)).not.toContain("poppy_session");
  expect((await app.inject("/health")).json().poppy.sessionHits).toBe(0);
});
it("uses configured endpoint origin despite a forged Host and accepts compatible minor versions", async () => {
  const { page, authorize } = setup();
  const p = await page();
  expect(
    (await authorize(p.code, { host: "attacker.example", "poppy-version": "1.42" })).statusCode,
  ).toBe(204);
});
it("rate limits browser submits and consumes even the rate-limited code", async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  const { app, page, submit } = setup();
  const p = await page();
  for (let i = 0; i < 1199; i++) await submit("x".repeat(43), "");
  const r = await submit(p.code, p.cookie);
  expect(r.statusCode).toBe(429);
  expect(r.headers["set-cookie"]).toBeUndefined();
  // New address can verify but the previous submit already consumed the code.
  const r2 = await app.inject({
    method: "POST",
    url: "/poppy/join/authorize",
    remoteAddress: "192.0.2.1",
    headers: { "poppy-version": "1.0", "poppy-session": session() },
    payload: { code: p.code },
  });
  expect(r2.statusCode).toBe(400);
  expect(r2.json()).toEqual({ error: "invalid_request" });
});
it("valid direct Web Bot Auth proof wins over the joined operator", async () => {
  const { app, page, authorize, submit, google } = setup(true, true);
  const p = await page();
  expect((await authorize(p.code)).statusCode).toBe(204);
  const joined = await submit(p.code, p.cookie);
  const cookie = (joined.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  await vi.waitFor(async () =>
    expect((await app.inject("/health")).json().agentVerification.directoriesLoaded).toBe("1/1"),
  );
  const keyid = createHash("sha256")
    .update(JSON.stringify({ crv: wbaJwk.crv, kty: wbaJwk.kty, x: wbaJwk.x }))
    .digest("base64url");
  const now = Date.now(),
    clock = Math.floor(now / 1000),
    identity = JSON.stringify(directOp.signatureAgent);
  const params = `("@authority" "@method" "signature-agent");created=${clock};expires=${clock + 60};keyid="${keyid}";alg="ed25519";nonce="${randomUUID()}";tag="web-bot-auth"`;
  const base = `"@authority": tracker.shop.example\n"@method": POST\n"signature-agent": ${identity}\n"@signature-params": ${params}`;
  const signature = sign(null, Buffer.from(base, "ascii"), wba.privateKey).toString("base64");
  const r = await app.inject({
    method: "POST",
    url: "/e",
    headers: {
      origin: config.siteOrigin,
      cookie,
      "signature-agent": identity,
      "signature-input": `sig1=${params}`,
      signature: `sig1=:${signature}:`,
    },
    payload: {
      name: "page_view",
      event_id: randomUUID(),
      client_id: "2.3",
      session_id: 3,
      timestamp_ms: now,
      session_started_ms: now,
      session_expires_ms: now + 1800000,
      consent: { analytics_storage: "granted" },
      params: {},
    },
  });
  expect(r.statusCode).toBe(200);
  expect(JSON.stringify(google.mock.calls)).toContain("openai%7Csignature_valid");
  expect(JSON.stringify(google.mock.calls)).not.toContain("poppy_session");
});
it("normalizes malformed authorization bodies and rejects non-JSON requests", async () => {
  const { app, page } = setup();
  const p = await page();
  const malformed = await app.inject({
    method: "POST",
    url: "/poppy/join/authorize",
    headers: { "content-type": "application/json", "poppy-version": "1.0" },
    payload: "{",
  });
  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: "invalid_request" });
  const form = await app.inject({
    method: "POST",
    url: "/poppy/join/authorize",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "poppy-version": "1.0",
      "poppy-session": session(),
    },
    payload: new URLSearchParams({ code: p.code }).toString(),
  });
  expect(form.statusCode).toBe(400);
  expect(form.json()).toEqual({ error: "invalid_request" });
  expect((await app.inject("/health")).json().poppy).toMatchObject({
    authorizeRequests: 2,
    authorizeRejected: { invalid_request: 2 },
  });
});
it("requires the cookie domain to cover both join origins", () => {
  const env = {
    GA4_MEASUREMENT_ID: "G-TEST",
    COOKIE_SECRET: "s".repeat(64),
    POPPY_JOIN: "on",
    POPPY_COMPANY_ORIGIN: config.poppyCompanyOrigin,
    POPPY_ENDPOINT_ORIGIN: config.poppyEndpointOrigin,
  };
  for (const COOKIE_DOMAIN of ["shop.example", ".SHOP.EXAMPLE", "example"])
    expect(configFromEnv({ ...env, COOKIE_DOMAIN }).poppyJoin).toBe(true);
  for (const COOKIE_DOMAIN of ["tracker.shop.example", "other.example", "hop.example"])
    expect(() => configFromEnv({ ...env, COOKIE_DOMAIN })).toThrow("COOKIE_DOMAIN");
  expect(() =>
    configFromEnv({
      ...env,
      COOKIE_DOMAIN: "shop.example",
      POPPY_ENDPOINT_ORIGIN: "https://othershop.example",
    }),
  ).toThrow("COOKIE_DOMAIN");
  expect(() => createApp({ ...config, cookieDomain: undefined })).toThrow("COOKIE_DOMAIN");
});
it.each(["text/plain", "multipart/form-data; boundary=example", "application/octet-stream"])(
  "returns an uncached HTML error for a browser submit using %s",
  async (contentType) => {
    const { app, page } = setup();
    const p = await page();
    const r = await app.inject({
      method: "POST",
      url: "/poppy/join",
      headers: { "content-type": contentType, cookie: p.cookie },
      payload: new URLSearchParams({ code: p.code }).toString(),
    });
    expect(r.statusCode).toBe(400);
    expect(r.headers["content-type"]).toContain("text/html");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(r.body).toContain("Start again");
  },
);
it.each([true, false])(
  "served script enables ping credentials only for POPPY_JOIN=%s",
  async (enabled) => {
    const dir = await mkdtemp(join(tmpdir(), "poppy-bundle-"));
    try {
      const bundle = join(dir, "s.js");
      await build({
        entryPoints: ["src/client/index.ts"],
        outfile: bundle,
        bundle: true,
        format: "iife",
        target: "es2022",
      });
      const app = createApp(
        { ...config, poppyJoin: enabled },
        undefined,
        {},
        pathToFileURL(bundle),
      );
      apps.push(app);
      const response = await app.inject("/s.js");
      expect(response.statusCode).toBe(200);
      const source = response.body;
      expect(source.includes('document.currentScript.dataset.poppyJoin="on";')).toBe(enabled);
      const p = browserPage([["consent", "default", { analytics_storage: "denied" }]], { source });
      const denied = p.fetcher.mock.calls.filter(([url]) => String(url).endsWith("/d"));
      expect(denied).toHaveLength(1);
      expect(denied[0]![1]?.credentials).toBe(enabled ? "include" : "omit");
      expect(p.cookieReads()).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
it("denied pings use only the Poppy cookie and keep page identity, transport and unrelated cookies private", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const logs = vi.spyOn(console, "info").mockImplementation(() => {});
  const { app, page, authorize, submit, google } = setup();
  const p = await page();
  expect((await authorize(p.code)).statusCode).toBe(204);
  const joined = await submit(p.code, p.cookie);
  const poppy = (joined.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  const analytics = serverIdentity(config).cookie.split(";")[0]!;
  const other = analytics + "; _ga=GA1.1.987654321.123456789; another=private-cookie-canary";
  const payload = {
    name: "page_view",
    client_id: "3.4",
    session_id: 3,
    page_id: "456",
    hit_index: 1,
    consent: { analytics_storage: "denied" },
    params: {},
  };
  for (const cookie of ["", other, poppy, other + "; " + poppy]) {
    const response = await app.inject({
      method: "POST",
      url: "/d",
      headers: { origin: config.siteOrigin, cookie },
      payload,
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.headers["access-control-allow-origin"]).toBe(config.siteOrigin);
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  }
  const calls = google.mock.calls as unknown as [string, RequestInit][];
  const normalize = ([url, init]: [string, RequestInit], stripLabels = false) => {
    const u = new URL(String(url)),
      body = new URLSearchParams(String(init.body ?? ""));
    if (stripLabels)
      for (const fields of [u.searchParams, body]) {
        fields.delete("ep.vv_type");
        fields.delete("ep.vv_detail");
      }
    // Each delivery owns a fresh AbortSignal; compare all transported fields.
    const { signal: _signal, ...transport } = init;
    return { url: u.href, ...transport, body: body.toString() };
  };
  expect(normalize(calls[0]!)).toEqual(normalize(calls[1]!));
  expect(normalize(calls[2]!)).toEqual(normalize(calls[3]!));
  expect(normalize(calls[0]!, true)).toEqual(normalize(calls[3]!, true));
  expect(JSON.stringify(calls[3])).toContain("poppy_session");
  const withdrawal = await app.inject({
    method: "POST",
    url: "/p",
    headers: { origin: config.siteOrigin, cookie: other + "; " + poppy },
    payload: {},
  });
  // Withdrawal keeps deleting the analytics cookie and never touches the Poppy cookie.
  expect(String(withdrawal.headers["set-cookie"])).toMatch(/^vanilla_session=;/);
  expect(String(withdrawal.headers["set-cookie"])).not.toContain("vanilla_poppy");
  await app.inject({
    method: "POST",
    url: "/d",
    headers: { origin: config.siteOrigin, cookie: "vanilla_poppy=unknown" },
    payload: { ...payload, page_id: "789" },
  });
  const health = (await app.inject("/health")).json().poppy;
  expect(health).toMatchObject({
    sessionHits: 2,
    sessionUnknown: 1,
    sessionHitsByRoute: { events: 0, pings: 2 },
  });
  const lines = logs.mock.calls.map(([line]) => JSON.parse(String(line).slice(6)));
  const labelled = lines.filter((line) => ["/d", "/p"].includes(line.route));
  expect(labelled).toHaveLength(2);
  const sidHash = createHash("sha256").update("session").digest("hex");
  for (const line of labelled)
    expect(line).toMatchObject({
      operator: poppyOp.operator,
      "sid-hash": sidHash,
      ip: "127.0.0.0/24",
    });
  expect(lines.find((line) => line.route === "/poppy/join" && line.status === 303)).toMatchObject({
    "sid-hash": sidHash,
  });
  for (const secret of [analytics, "GA1.1.987654321.123456789", "private-cookie-canary", poppy]) {
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(calls)).not.toContain(secret);
  }
  const preflight = await app.inject({
    method: "OPTIONS",
    url: "/d",
    headers: { origin: config.siteOrigin, "access-control-request-method": "POST" },
  });
  expect(preflight.headers["access-control-allow-origin"]).toBe(config.siteOrigin);
  expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
  const foreign = await app.inject({
    method: "POST",
    url: "/d",
    headers: { origin: "https://foreign.example", cookie: poppy },
    payload,
  });
  expect(foreign.statusCode).toBe(403);
  expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
});
it("restores only hashed live sessions from a writable data directory across restarts", async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  const dir = await mkdtemp(join(tmpdir(), "poppy-sessions-"));
  try {
    const first = setup(true, false, dir);
    const p = await first.page();
    expect((await first.authorize(p.code)).statusCode).toBe(204);
    const joined = await first.submit(p.code, p.cookie);
    const cookie = (joined.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    await first.app.close();
    const raw = await readFile(join(dir, "poppy-sessions.json"), "utf8");
    const id = cookie.split("=")[1]!;
    expect(raw).not.toContain(id);
    expect(raw).not.toContain(iss);
    const saved = JSON.parse(raw);
    expect(Object.keys(saved)).toEqual([createHash("sha256").update(id).digest("hex")]);
    expect(Object.values(saved)[0]).toEqual({
      operator: poppyOp.operator,
      "sid-hash": createHash("sha256").update("session").digest("hex"),
      expires: expect.any(Number),
    });
    const next = setup(true, false, dir);
    const request = {
      method: "POST" as const,
      url: "/d",
      headers: { origin: config.siteOrigin, cookie },
      payload: {
        name: "page_view",
        client_id: "3.4",
        session_id: 3,
        page_id: "456",
        hit_index: 1,
        consent: { analytics_storage: "denied" },
        params: {},
      },
    };
    expect((await next.app.inject(request)).headers["set-cookie"]).toBeUndefined();
    expect(JSON.stringify(next.google.mock.calls)).toContain("poppy_session");
    await next.app.close();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 86400001);
    const expired = setup(true, false, dir);
    await expired.app.inject(request);
    expect(JSON.stringify(expired.google.mock.calls)).not.toContain("poppy_session");
    expect((await expired.app.inject("/health")).json().poppy.sessionUnknown).toBe(1);
    await expired.app.close();
    expect(JSON.parse(await readFile(join(dir, "poppy-sessions.json"), "utf8"))).toEqual({});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("counts and logs each labelled event delivery attempt, including a retry", async () => {
  const logs = vi.spyOn(console, "info").mockImplementation(() => {});
  const { app, page, authorize, submit, google } = setup();
  const p = await page();
  await authorize(p.code);
  const joined = await submit(p.code, p.cookie);
  const cookie = (joined.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  const now = Date.now();
  const request = {
    method: "POST" as const,
    url: "/e",
    headers: { origin: config.siteOrigin, cookie },
    payload: {
      name: "page_view",
      event_id: randomUUID(),
      client_id: "3.4",
      session_id: 3,
      timestamp_ms: now,
      session_started_ms: now,
      session_expires_ms: now + 1800000,
      consent: { analytics_storage: "granted" },
      params: {},
    },
  };
  google.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await app.inject(request)).statusCode).toBe(503);
  expect((await app.inject(request)).statusCode).toBe(204);
  expect((await app.inject("/health")).json().poppy).toMatchObject({
    sessionHits: 2,
    sessionHitsByRoute: { events: 2, pings: 0 },
  });
  const labelled = logs.mock.calls
    .map(([line]) => JSON.parse(String(line).slice(6)))
    .filter((line) => line.route === "/e");
  expect(labelled.map((line) => line.status)).toEqual([503, 204]);
});
it("keeps persistence opt-in through POPPY_SESSION_DIR", async () => {
  const env = { GA4_MEASUREMENT_ID: "G-TEST", COOKIE_SECRET: "s".repeat(64) };
  expect(configFromEnv(env).poppySessionDir).toBeUndefined();
  expect(configFromEnv({ ...env, POPPY_SESSION_DIR: "" }).poppySessionDir).toBeUndefined();
  const dir = await mkdtemp(join(tmpdir(), "poppy-config-"));
  try {
    expect(configFromEnv({ ...env, POPPY_SESSION_DIR: dir }).poppySessionDir).toBe(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("reapplies obvious-bot evidence when a Poppy session expires before an event retry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "info").mockImplementation(() => {});
  const { app, page, authorize, submit, google } = setup();
  const p = await page();
  await authorize(p.code);
  const joined = await submit(p.code, p.cookie);
  const cookie = (joined.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  vi.setSystemTime(Date.now() + 86400000 - 15000);
  const now = Date.now();
  const request = {
    method: "POST" as const,
    url: "/e",
    headers: { origin: config.siteOrigin, cookie, "user-agent": "HeadlessChrome" },
    payload: {
      name: "page_view",
      event_id: randomUUID(),
      client_id: "3.4",
      session_id: 3,
      timestamp_ms: now,
      session_started_ms: now,
      session_expires_ms: now + 1800000,
      consent: { analytics_storage: "granted" },
      params: {},
    },
  };
  google.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await app.inject(request)).statusCode).toBe(503);
  expect(JSON.stringify(google.mock.calls[0])).toContain("agent_verified");
  vi.setSystemTime(Date.now() + 30000);
  expect((await app.inject(request)).statusCode).toBe(204);
  expect(JSON.stringify(google.mock.calls[1])).toContain("bot_automation");
  expect(JSON.stringify(google.mock.calls[1])).not.toContain("poppy_session");
});
