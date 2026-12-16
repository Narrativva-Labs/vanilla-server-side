import { isIP } from "node:net";
import { DEFAULT_EVENTS } from "../shared/settings.js";
export function configFromEnv(env = process.env) {
  const poppyJoin = env.POPPY_JOIN ?? "off";
  if (!["on", "off"].includes(poppyJoin)) throw new Error("POPPY_JOIN must be on or off");
  const httpsOrigin = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`Set ${name}`);
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== value)
      throw new Error(`${name} must be an HTTPS origin without a trailing slash`);
    return value;
  };
  const poppyCompanyOrigin = poppyJoin === "on" ? httpsOrigin("POPPY_COMPANY_ORIGIN") : undefined;
  const poppyEndpointOrigin = poppyJoin === "on" ? httpsOrigin("POPPY_ENDPOINT_ORIGIN") : undefined;
  const poppyReturnUrl =
    poppyJoin === "on" ? (env.POPPY_RETURN_URL ?? poppyCompanyOrigin + "/") : undefined;
  if (poppyReturnUrl) {
    const url = new URL(poppyReturnUrl);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.origin !== poppyCompanyOrigin
    )
      throw new Error("POPPY_RETURN_URL must be on POPPY_COMPANY_ORIGIN");
  }
  const siteOrigin = new URL(env.SITE_ORIGIN ?? "http://localhost:3000").origin;
  const measurementId = env.GA4_MEASUREMENT_ID ?? "";
  if (env.GA4_API_SECRET) console.warn("GA4_API_SECRET is ignored; all events use /g/collect");
  if (!/^G-[A-Z0-9]+$/.test(measurementId) || measurementId === "G-XXXXXXXXXX") {
    throw new Error("Set GA4_MEASUREMENT_ID");
  }
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  const region = env.GA4_REGION || undefined;
  if (region !== undefined && region !== "eu") throw new Error("GA4_REGION must be eu or unset");
  const deniedPings = env.DENIED_PINGS || "on";
  if (deniedPings !== "on" && deniedPings !== "off")
    throw new Error("DENIED_PINGS must be on or off");
  const deniedPingIp = env.DENIED_PING_IP || "full";
  if (!["full", "truncated", "off"].includes(deniedPingIp))
    throw new Error("DENIED_PING_IP must be full, truncated or off");
  const deniedPingUserAgent = env.DENIED_PING_USER_AGENT || "on";
  if (deniedPingUserAgent !== "on" && deniedPingUserAgent !== "off")
    throw new Error("DENIED_PING_USER_AGENT must be on or off");
  const logEvents = env.LOG_EVENTS || "off";
  if (logEvents !== "on" && logEvents !== "off") throw new Error("LOG_EVENTS must be on or off");
  const agentVerification = env.AGENT_VERIFICATION || "off";
  if (agentVerification !== "on" && agentVerification !== "off")
    throw new Error("AGENT_VERIFICATION must be on or off");
  const flagSpoofedClaims = env.FLAG_SPOOFED_CLAIMS ?? "off";
  if (!["on", "off"].includes(flagSpoofedClaims))
    throw new Error("FLAG_SPOOFED_CLAIMS must be on or off");
  const verdictEcho = env.VERDICT_ECHO || agentVerification;
  if (verdictEcho !== "on" && verdictEcho !== "off")
    throw new Error("VERDICT_ECHO must be on or off");
  const filterObviousBots = env.FILTER_OBVIOUS_BOTS || "off";
  if (!["on", "off"].includes(filterObviousBots))
    throw new Error("FILTER_OBVIOUS_BOTS must be on or off");
  const keepQueryParams = (env.KEEP_QUERY_PARAMS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (keepQueryParams.some((s) => !/^[a-zA-Z0-9_-]+$/.test(s)))
    throw new Error("Invalid KEEP_QUERY_PARAMS");
  const trackerHost = env.TRACKER_DOMAIN;
  if (
    agentVerification === "on" &&
    (!trackerHost || !/^[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(trackerHost))
  )
    throw new Error("Set TRACKER_DOMAIN to the external tracker host");
  const cookieSecret = env.COOKIE_SECRET ?? "";
  if (cookieSecret.length < 32 || cookieSecret.startsWith("replace-"))
    throw new Error("COOKIE_SECRET must contain at least 32 characters");
  const cookieDomain = env.COOKIE_DOMAIN || new URL(siteOrigin).hostname.replace(/^www\./, "");
  if (!/^[a-z0-9.-]+$/i.test(cookieDomain)) throw new Error("Invalid COOKIE_DOMAIN");
  if (poppyJoin === "on") {
    const domain = cookieDomain.toLowerCase().replace(/^\./, "");
    for (const origin of [poppyCompanyOrigin!, poppyEndpointOrigin!]) {
      const host = new URL(origin).hostname.toLowerCase();
      if (host !== domain && !host.endsWith("." + domain))
        throw new Error(
          "COOKIE_DOMAIN must cover both POPPY_COMPANY_ORIGIN and POPPY_ENDPOINT_ORIGIN hosts",
        );
    }
  }
  const allowedEvents = (env.TRACKED_EVENTS ?? DEFAULT_EVENTS)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    !allowedEvents.length ||
    allowedEvents.some((s) => !/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(s) || s === "page_view")
  )
    throw new Error("Invalid TRACKED_EVENTS (page_view is managed automatically)");
  if (
    env.HEALTH_TOKEN !== undefined &&
    (!env.HEALTH_TOKEN || env.HEALTH_TOKEN.trim() !== env.HEALTH_TOKEN)
  )
    throw new Error("Invalid HEALTH_TOKEN: use a nonempty token without surrounding whitespace");
  const proxies = env.TRUST_PROXY?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    poppyJoin: poppyJoin === "on",
    poppySessionDir: env.POPPY_SESSION_DIR || undefined,
    poppyCompanyOrigin,
    poppyEndpointOrigin,
    poppyReturnUrl,
    filterObviousBots: filterObviousBots === "on",
    keepQueryParams,
    region: region as "eu" | undefined,
    deniedPings: deniedPings === "on",
    deniedPingIp: deniedPingIp as "full" | "truncated" | "off",
    deniedPingUserAgent: deniedPingUserAgent === "on",
    flagSpoofedClaims: flagSpoofedClaims === "on",
    agentVerification: agentVerification === "on",
    verdictEcho: verdictEcho === "on",
    trackerHost,
    healthToken: env.HEALTH_TOKEN,
    trustProxy: validateTrustProxy(proxies),
    logEvents: logEvents === "on",
    allowedEvents,
    cookieSecret,
    cookieDomain,
    siteOrigin,
    measurementId,
    port,
    host: env.HOST ?? "0.0.0.0",
  };
}

export function validateTrustProxy(proxies: string[] | false | undefined) {
  if (proxies === false || proxies === undefined) return proxies;
  for (const proxy of proxies ?? []) {
    if (["loopback", "linklocal", "uniquelocal"].includes(proxy)) continue;
    const [address, prefix, extra] = proxy.split("/");
    const version = isIP(address!);
    if (
      !version ||
      extra !== undefined ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))
    )
      throw new Error("Invalid TRUST_PROXY entry: " + proxy);
  }
  return proxies.length ? proxies : (false as const);
}
