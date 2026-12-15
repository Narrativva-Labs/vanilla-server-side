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
function setup(on = true, direct = false) {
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
    { ...config, poppyJoin: on, agentVerification: direct, trackerHost: "tracker.shop.example" },
    google,
    {
      registry: [
        { ...defaultRegistry[0]!, poppyClientId: iss, poppyJwksUri: keys },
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
