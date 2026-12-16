import { createPoppySessions, type PoppySession } from "./poppy-sessions.js";
import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { FastifyInstance, FastifyRequest } from "fastify";
import * as library from "visitor-verdict-server";
import {
  createPoppyVerifier,
  type AgentFields,
  type AgentVerifierOptions,
} from "./agent-verification.js";
import { createRateLimit } from "./rate-limit.js";

export interface PoppyConfig {
  poppyJoin?: boolean;
  poppyCompanyOrigin?: string;
  poppyEndpointOrigin?: string;
  poppyReturnUrl?: string;
  cookieDomain?: string;
  /** Persist hashed sessions only when this directory is explicitly configured. */
  poppySessionDir?: string;
}
const hash = (value: string, length: number) =>
  createHash("sha256").update(value).digest("hex").slice(0, length);
const random = () => randomBytes(32).toString("base64url");
function cookie(req: FastifyRequest, name: string) {
  const values = (req.headers.cookie ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(name + "="));
  return values.length === 1 ? values[0]!.slice(name.length + 1) : undefined;
}
/** Expand IPv6 through the URL parser, then retain only its first three 16-bit groups. */
export function truncatedIp(ip: string) {
  if (ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (isIP(ip) === 4) return ip.split(".").slice(0, 3).join(".") + ".0/24";
  if (isIP(ip) !== 6) return "unknown";
  const [left = "", right = ""] = ip.split("::");
  const a = left ? left.split(":") : [];
  const b = right ? right.split(":") : [];
  const groups = ip.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a;
  return (
    groups
      .slice(0, 3)
      .map((v) => Number.parseInt(v, 16).toString(16))
      .join(":") + "::/48"
  );
}
function claims(req: FastifyRequest): Record<string, unknown> | undefined {
  try {
    const raw = req.headers["poppy-session"];
    if (typeof raw !== "string" || raw.length > 16384) return;
    const parser = (
      library as unknown as { parsePoppyJwt?: (s: string) => { p: Record<string, unknown> } }
    ).parsePoppyJwt;
    const p = parser
      ? parser(raw).p
      : JSON.parse(Buffer.from(raw.split(".")[1]!, "base64url").toString());
    const result: Record<string, unknown> = {};
    for (const key of ["iss", "aud", "htm", "htu", "iat", "sid-hash"])
      if (typeof p[key] === "string" || typeof p[key] === "number") result[key] = p[key];
    if (typeof p.jti === "string") result.jtiHash = hash(p.jti, 12);
    // Session identifiers are pseudonymous secrets; retain only a digest.
    if (typeof p.sid === "string") result["sid-hash"] = hash(p.sid, 64);
    // Delegation timing explains poppy_time rejections; only public header and time claims.
    const header = JSON.parse(Buffer.from(raw.split(".")[0]!, "base64url").toString());
    if (typeof header?.poppy_dlg === "string") {
      const [dh, dp] = header.poppy_dlg
        .split(".")
        .slice(0, 2)
        .map((part: string) => JSON.parse(Buffer.from(part, "base64url").toString()));
      result.dlg = {
        alg: typeof dh?.alg === "string" ? dh.alg : undefined,
        iat: typeof dp?.iat === "number" ? dp.iat : undefined,
        exp: typeof dp?.exp === "number" ? dp.exp : undefined,
        nbf: typeof dp?.nbf === "number" ? dp.nbf : undefined,
      };
    }
    return result;
  } catch {
    return;
  }
}

export function registerPoppyJoin(
  app: FastifyInstance,
  config: PoppyConfig,
  options: AgentVerifierOptions,
) {
  const counters = {
    joinPages: 0,
    authorizeRequests: 0,
    authorizeVerified: 0,
    authorizeRejected: {} as Record<string, number>,
    joins: 0,
    sessionHits: 0,
    sessionUnknown: 0,
    sessionHitsByRoute: { events: 0, pings: 0 },
  };
  type Session = PoppySession;
  type Code = {
    binding: string;
    expires: number;
    authorized?: { session: Session; verdict: AgentFields };
  };
  const codes = new Map<string, Code>();
  const store = config.poppyJoin ? createPoppySessions(config.poppySessionDir) : undefined;
  const sessions = store?.sessions ?? new Map<string, Session>();
  const labelled = new WeakMap<FastifyRequest, Session>();
  const diagnostics = new WeakMap<FastifyRequest, Record<string, unknown>>();
  const sweep = () => {
    for (const [key, entry] of codes) if (entry.expires <= Date.now()) codes.delete(key);
    let changed = false;
    for (const [key, entry] of sessions)
      if (entry.expires <= Date.now()) {
        sessions.delete(key);
        changed = true;
      }
    if (changed) void store?.save();
  };
  const label = (req: FastifyRequest): AgentFields | undefined => {
    if (!config.poppyJoin) return;
    const id = cookie(req, "vanilla_poppy");
    if (id === undefined) return;
    const idHash = hash(id, 64);
    const session = sessions.get(idHash);
    if (!session) {
      counters.sessionUnknown++;
      return;
    }
    if (session.expires <= Date.now()) {
      sessions.delete(idHash);
      void store?.save();
      return;
    }
    counters.sessionHits++;
    const path = req.url.split("?")[0];
    counters.sessionHitsByRoute[path === "/e" ? "events" : "pings"]++;
    labelled.set(req, session);
    return {
      verification: "signature_valid",
      reason: "poppy_valid",
      agent_purpose: "user_directed",
      claimed: { uaTokens: [], signatureAgents: [], poppySession: true },
      signatures: [],
      verified: { operator: session.operator, method: "poppy", expiresAt: session.expires / 1000 },
    };
  };
  if (!config.poppyJoin) return { counters, label };
  app.addHook("onResponse", async (req, reply) => {
    const session = labelled.get(req);
    if (session) {
      console.info(
        "poppy " +
          JSON.stringify({
            time: new Date().toISOString(),
            method: req.method,
            route: req.url.split("?")[0],
            status: reply.statusCode,
            ip: truncatedIp(req.ip),
            "sid-hash": session.sidHash,
            operator: session.operator,
          }),
      );
    }
    if (!req.url.split("?")[0]?.startsWith("/poppy/")) return;
    const names = [
      "poppy-session",
      "poppy-version",
      "poppy-extensions",
      "authorization",
      "signature",
      "signature-input",
      "signature-agent",
      "sec-fetch-site",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "sec-fetch-user",
    ];
    for (const name of Object.keys(req.headers))
      if (name.startsWith("sec-fetch-") && !names.includes(name)) names.push(name);
    console.info(
      "poppy " +
        JSON.stringify({
          time: new Date().toISOString(),
          method: req.method,
          route: req.url.split("?")[0],
          status: reply.statusCode,
          ip: truncatedIp(req.ip),
          userAgent: req.headers["user-agent"],
          headers: Object.fromEntries(names.map((name) => [name, req.headers[name] !== undefined])),
          session: claims(req),
          verdict: "not_run",
          detail: "not_applicable",
          ...diagnostics.get(req),
        }),
    );
  });
  if (!config.poppyCompanyOrigin || !config.poppyEndpointOrigin || !config.cookieDomain)
    throw new Error("Set POPPY_COMPANY_ORIGIN, POPPY_ENDPOINT_ORIGIN and COOKIE_DOMAIN");
  const verifier = createPoppyVerifier(
    config.poppyEndpointOrigin,
    config.poppyCompanyOrigin,
    options,
  );
  const limiter = createRateLimit();
  const timer = setInterval(() => {
    sweep();
    limiter.sweep();
  }, 60000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    verifier.close();
    codes.clear();
    await store?.flush();
    sessions.clear();
    limiter.clear();
  });
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      const fields = new URLSearchParams(body as string);
      done(null, { code: fields.getAll("code").length === 1 ? fields.get("code") : undefined });
    },
  );
  const codeOf = (req: FastifyRequest) => {
    const value = (req.body as { code?: unknown } | undefined)?.code;
    return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
  };
  app.get("/poppy/join", { exposeHeadRoute: false }, async (req, reply) => {
    counters.joinPages++;
    sweep();
    reply
      .header("Cache-Control", "no-store")
      .header("Content-Security-Policy", "frame-ancestors 'none'")
      .header("Cross-Origin-Opener-Policy", "same-origin")
      .type("text/html");
    const release = limiter.claim(req.ip);
    if (!release || codes.size >= 10000) {
      release?.();
      return reply.code(429).send("<p>Try again later.</p>");
    }
    release();
    const code = random(),
      binding = random();
    codes.set(code, { binding, expires: Date.now() + 60000 });
    diagnostics.set(req, { codeHash: hash(code, 8) });
    return reply
      .header(
        "Set-Cookie",
        `__Host-poppy_join=${binding}; Path=/; Max-Age=60; Secure; HttpOnly; SameSite=Strict`,
      )
      .send(
        `<!doctype html><title>Connecting</title><form method="post" action="/poppy/join"><input type="hidden" name="code" value="${code}"><button type="submit">Continue</button></form>`,
      );
  });
  app.post(
    "/poppy/join/authorize",
    {
      onRequest: async () => {
        counters.authorizeRequests++;
      },
      errorHandler: (_error, req, reply) => {
        counters.authorizeRejected.invalid_request =
          (counters.authorizeRejected.invalid_request ?? 0) + 1;
        diagnostics.set(req, { verdict: "not_run", detail: "invalid_request" });
        return reply
          .header("Cache-Control", "no-store")
          .code(400)
          .send({ error: "invalid_request" });
      },
    },
    async (req, reply) => {
      sweep();
      reply.header("Cache-Control", "no-store");
      const code = codeOf(req);
      if (code) diagnostics.set(req, { codeHash: hash(code, 8) });
      const reject = (error: string, status = 400) => {
        counters.authorizeRejected[error] = (counters.authorizeRejected[error] ?? 0) + 1;
        diagnostics.set(req, { verdict: "not_run", detail: error, ...diagnostics.get(req), error });
        return reply.code(status).send({ error });
      };
      const version = req.headers["poppy-version"];
      if (typeof version !== "string" || version.length > 32 || !/^1\.[0-9]+$/.test(version))
        return reject("version_unsupported");
      if (!req.headers["content-type"]?.startsWith("application/json"))
        return reject("invalid_request");
      const release = limiter.claim(req.ip);
      if (!release) return reject("invalid_request", 429);
      try {
        let verdict: AgentFields | undefined;
        try {
          verdict = await verifier.verify(req);
        } catch {
          /* Fail closed. */
        }
        diagnostics.set(req, {
          ...diagnostics.get(req),
          operator: verdict?.verified?.operator,
          verdict: verdict?.verification ?? "none",
          detail: verdict?.poppy?.reason ?? verdict?.reason ?? "verification_failed",
        });
        if (req.headers.authorization !== undefined) {
          reply.header(
            "WWW-Authenticate",
            'Bearer error="insufficient_scope", scope="poppy:browser-sign-in"',
          );
          return reject("insufficient_scope", 403);
        }
        if (verdict?.poppy?.result !== "signature_valid" || !verdict.verified)
          return reject("invalid_session");
        const entry = code ? codes.get(code) : undefined;
        // Recheck after asynchronous verification: a browser submit or another authorization may win.
        if (!entry || entry.expires <= Date.now() || entry.authorized)
          return reject("invalid_request");
        const sidHash = claims(req)?.["sid-hash"];
        if (typeof sidHash !== "string" || !/^[a-f0-9]{64}$/.test(sidHash))
          return reject("invalid_session");
        const operator = verdict.verified.operator;
        entry.authorized = {
          session: { operator, sidHash, expires: 0 },
          verdict,
        };
        counters.authorizeVerified++;
        return reply.code(204).send();
      } finally {
        release();
      }
    },
  );
  app.post(
    "/poppy/join",
    {
      errorHandler: (_error, _req, reply) =>
        reply
          .header("Cache-Control", "no-store")
          .type("text/html")
          .code(400)
          .send("<p>Connection failed. Start again.</p>"),
    },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store").type("text/html");
      const code = codeOf(req),
        entry = code ? codes.get(code) : undefined;
      if (code) {
        codes.delete(code);
        diagnostics.set(req, { codeHash: hash(code, 8) });
      }
      const release = limiter.claim(req.ip);
      if (!release) return reply.code(429).send("<p>Try again later.</p>");
      release();
      sweep();
      if (
        !entry ||
        entry.expires <= Date.now() ||
        !entry.authorized ||
        cookie(req, "__Host-poppy_join") !== entry.binding ||
        !req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")
      )
        return reply.code(400).send("<p>Connection failed. Start again.</p>");
      if (sessions.size >= 10000) return reply.code(429).send("<p>Try again later.</p>");
      const id = random();
      sessions.set(hash(id, 64), { ...entry.authorized.session, expires: Date.now() + 86400000 });
      await store?.save();
      diagnostics.set(req, {
        ...diagnostics.get(req),
        "sid-hash": entry.authorized.session.sidHash,
        operator: entry.authorized.session.operator,
      });
      counters.joins++;
      return reply
        .header("Set-Cookie", [
          `vanilla_poppy=${id}; Domain=${config.cookieDomain}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400`,
          "__Host-poppy_join=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict",
        ])
        .code(303)
        .header("Location", config.poppyReturnUrl ?? config.poppyCompanyOrigin + "/")
        .send();
    },
  );
  return { counters, label };
}
