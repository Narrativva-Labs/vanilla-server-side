import {
  createVerifier,
  MemoryNonceStore,
  defaultRegistry,
  type AgentVerdict,
  type VerifierOptions,
} from "visitor-verdict-server";
import type { FastifyRequest } from "fastify";

export type AgentFields = AgentVerdict & { obviousBot?: boolean; proofExpiresAt?: number };
// Test dependencies are supplied in code, never from the environment or a request.
export type AgentVerifierOptions = Partial<
  Pick<VerifierOptions, "fetcher" | "now" | "flagSpoofedClaims" | "registry">
>;
// Key directories and IP lists load in the background; a slow operator endpoint (about 0.9 s
// from a European VPS for chatgpt.com) must not be aborted by the per-hit deadline.
const FETCH_TIMEOUT_MS = 3000;
// Join authorization is a backend-to-backend call no page load waits on, and a rejection costs the
// whole Poppy session (Muse does not retry). A cold key cache needs the client document and its
// JWKS in sequence, which outgrew the default 1.5 s deadline once on 2026-12-16.
const POPPY_DEADLINE_MS = 5000;
const warnings = new Map<string, number>();
function warnRefresh(host: string, reason: string) {
  const now = Date.now();
  const previous = warnings.get(host);
  if (previous !== undefined && now >= previous && now - previous < 600000) return;
  for (const [name, at] of warnings) if (now < at || now - at >= 600000) warnings.delete(name);
  if (!warnings.has(host) && warnings.size >= 128) return;
  warnings.delete(host);
  warnings.set(host, now);
  console.warn(`Agent verification refresh failed for ${host}: ${reason}`);
}

export function createAgentLabeller(host: string | undefined, options: AgentVerifierOptions) {
  if (!host) throw new Error("Set TRACKER_DOMAIN to the external tracker host");
  const now = options.now ?? (() => Date.now() / 1000);
  const nonceStore = new MemoryNonceStore(10000, now, 2500);
  const verifier = createVerifier({
    ...options,
    registry: options.registry ?? defaultRegistry,
    now,
    nonceStore,
    // ChatGPT agent signatures observed at exactly 3600 s (2026-11-20); keep headroom.
    maxLifetimeSeconds: 7200,
    authorities: [host],
    reverseDns: { enabled: false },
    fetchTimeoutMs: FETCH_TIMEOUT_MS,
    onRefresh: (event) => {
      if (!event.ok) warnRefresh(event.hostname || "unknown", event.reason ?? "refresh_failed");
    },
  });
  console.info(`Agent verification on for ${host}`);
  try {
    // Fetch the operator key directories now and refresh them shortly before they expire, so the
    // first signed hit and hits during a refresh do not wait for a slow directory. Startup never
    // waits for this; cache misses only start background loads.
    void Promise.resolve(
      verifier.warm({
        refreshAhead: true,
        ...(options.flagSpoofedClaims ? { ipLists: true } : {}),
      }),
    ).catch(() => {});
  } catch {
    // Warm-up is optional.
  }
  const label = async (req: FastifyRequest): Promise<AgentFields | undefined> => {
    try {
      const verdict = await verifier.verify(
        {
          method: req.method,
          host,
          // Preserve original client hints/fetch metadata as well as signed fields.
          headers: req.raw.rawHeaders,
          clientIp: req.ip,
          // Fastify selects the nearest untrusted hop using the configured trustProxy rules;
          // forwarded headers from an untrusted socket peer cannot replace its IP.
          ipTrusted: true,
          target: req.url,
        },
        { cacheOnly: true },
      );
      // Anchor IP evidence to verification time, before any wait for session delivery.
      return verdict.verification === "ip_match"
        ? { ...verdict, proofExpiresAt: now() + 30 * 60 }
        : verdict;
    } catch {
      return undefined;
    }
  };
  /** Stop the background refresh timers; call from the app's onClose hook. */
  const close = () => {
    try {
      verifier.close();
    } catch {
      // Nothing left to stop.
    }
  };
  const status = () => {
    const state = verifier.status();
    return {
      enabled: true,
      replay: nonceStore.status(),
      directoriesLoaded: `${state.directories.loaded}/${state.directories.total}`,
      lastRefreshOk: state.lastRefreshOk,
    };
  };
  return { label, close, status };
}

/**
 * Poppy requires an injected transport. Only HTTPS requests to the hosts of the registry's pinned
 * Poppy client metadata and JWKS URLs are allowed; request claims cannot add destinations, and the
 * library already asks for manual redirects.
 */
export function poppyFetcher(
  registry: NonNullable<AgentVerifierOptions["registry"]>,
): NonNullable<VerifierOptions["fetcher"]> {
  const hosts = new Set<string>();
  for (const entry of registry)
    for (const url of [entry.poppyClientId, entry.poppyJwksUri])
      if (url) hosts.add(new URL(url).host);
  return (url, init) => {
    const target = new URL(url);
    if (target.protocol !== "https:" || !hosts.has(target.host))
      return Promise.reject(new Error("Poppy fetch destination not allowed"));
    return fetch(target, { ...init, redirect: "manual" });
  };
}

/** Join authorization performs network verification, using only the configured public origin. */
export function createPoppyVerifier(
  origin: string,
  audience: string,
  options: AgentVerifierOptions,
) {
  const poppy = { enabled: true, audience };
  const registry = options.registry ?? defaultRegistry;
  const verifier = createVerifier({
    ...options,
    fetcher: options.fetcher ?? poppyFetcher(registry),
    registry,
    authorities: [new URL(origin).host],
    poppy,
    reverseDns: { enabled: false },
    fetchTimeoutMs: FETCH_TIMEOUT_MS,
    deadlineMs: POPPY_DEADLINE_MS,
  });
  return {
    verify: (req: FastifyRequest) =>
      verifier.verify({
        method: req.method,
        host: new URL(origin).host,
        target: req.url,
        headers: req.raw.rawHeaders,
        clientIp: req.ip,
        ipTrusted: true,
      }),
    close: () => verifier.close(),
  };
}
