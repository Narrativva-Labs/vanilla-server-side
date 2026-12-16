# Poppy browser join

Poppy 1.0 browser join is optional and disabled by default. It links a browser
controlled by a personal agent to a verified signed-out Session. It does not
provide account sign-in or change existing login cookies.

Configure the tracker:

```dotenv
POPPY_JOIN=on
POPPY_COMPANY_ORIGIN=https://demoshop.frantisekbujnovsky.com
POPPY_ENDPOINT_ORIGIN=https://q4vtk8.demoshop.frantisekbujnovsky.com
POPPY_RETURN_URL=https://demoshop.frantisekbujnovsky.com/
COOKIE_DOMAIN=demoshop.frantisekbujnovsky.com
```

Both origins must be HTTPS origins without a trailing slash. The company origin
is the exact expected Session JWT `aud`. The tracker origin supplies the trusted
host for request verification (`htu`), regardless of the incoming Host header.
The return URL defaults to the company origin plus `/` and must stay on that origin.
`AGENT_VERIFICATION` can remain off; join authorization always verifies Sessions.
Only client identities pinned in the bundled verifier registry can authorize joins.

On the **website**, publish `/.well-known/poppy.json` (merge with an existing document):

```json
{
  "protocol_version": "1.0",
  "organization": {
    "name": "Demo shop",
    "domain": "demoshop.frantisekbujnovsky.com"
  },
  "web": {
    "browser_session_endpoint": "https://q4vtk8.demoshop.frantisekbujnovsky.com/poppy/join"
  }
}
```

The personal agent opens `GET /poppy/join` as a top-level browser navigation,
reads the hidden code in software, and sends JSON `{"code":"..."}` from its
backend to `POST /poppy/join/authorize`, with `Poppy-Version: 1.0` and a signed
`Poppy-Session`. The audience is the website origin; the signed method is `POST`
and `htu` is the tracker's `/poppy/join/authorize` URL without query or fragment.
The browser then submits the page's form to `POST /poppy/join` within 60 seconds.
A successful submit returns 303 to the configured return URL.

The page sets only `__Host-poppy_join`, a host-only Secure, HttpOnly, SameSite=Strict
binding cookie lasting 60 seconds. Submit consumes the code on its first attempt,
even if binding or authorization is wrong. Success clears that binding cookie and
sets a separate `vanilla_poppy` cookie: Secure, HttpOnly, SameSite=Lax, Path=/,
Domain=`COOKIE_DOMAIN`, Max-Age=86400. Only the successful submit sets that session
cookie. The form must be submitted from the tracker page itself, not another site.

Later tracker hits carrying a live session cookie receive `agent_verified` with
`signature_valid`, claim `poppy_session`, and the verified operator. A valid direct
Web Bot Auth proof on that hit has precedence. Unknown or expired cookies are
silently ignored. The normal label memory rules still apply. No Session identifiers or cookies
are forwarded to the analytics destination.

Authorization errors use JSON: `version_unsupported` (400), `invalid_session`
(400), `invalid_request` (400). Because this tracker has no OAuth issuer, any
Authorization header is refused with 403 `insufficient_scope` and
`WWW-Authenticate: Bearer error="insufficient_scope", scope="poppy:browser-sign-in"`.
Retry the same code without a token and with a fresh Session proof. The verifier receives the original headers, including Authorization; token-bearing
requests receive the scope challenge because this tracker cannot accept account access. Browser failures return a simple error page and
set no cookies; start at GET again. Unsupported or malformed browser submission
bodies also return HTML 400 with `Cache-Control: no-store`. A body that cannot be
parsed cannot identify a code to consume, so discard that form and start again.
Rate limits or full stores return 429.

The served `s.js` prepends `document.currentScript.dataset.poppyJoin="on";`
only when `POPPY_JOIN=on`. The client reads this flag and sends `/d` with
`credentials: "include"`; off retains `credentials: "omit"` and emits no flag.
The client never reads the HttpOnly Poppy cookie. CORS already allows credentials
with the exact configured `SITE_ORIGIN`, including preflight; other origins are refused.
The website and tracker must be same-site for the SameSite=Lax cookie to reach pings.

With join enabled, `/d` (pings without consent) discards every cookie except
`vanilla_poppy` before processing, including before direct verification. Other
cookies never supply identity, client IDs, session stitching, fingerprints or log
fields. Denied ping client/page IDs remain page-local; Google receives only the
operator label, never the Poppy cookie ID, Session ID or Session hash. `/d` never
sets cookies. Consent withdrawal (`/p`) is unchanged in both modes: it cancels
pending deliveries and clears the analytics cookie, and it does not read or touch
`vanilla_poppy`. With join off, `/d` continues to omit credentials. Full events still require analytics
consent; no signal at all still sends nothing.

Codes remain in memory. Both stores are capped at 10,000 entries. Sessions expire
24 hours after join; the cookie is a bearer credential and should cover only the
necessary shared domain. Every successful join retains SHA-256 of the verified
Session `sid` for diagnostics, so repeated joins of one Session can be compared.

Persistence is opt-in: set `POPPY_SESSION_DIR` to a writable directory, for example
`POPPY_SESSION_DIR=/data`. Unset or empty means memory only, even when `/data`
exists. Sessions are saved atomically to `poppy-sessions.json` in that directory
(mode 0600). Its keys are SHA-256 cookie ID digests;
values contain only `operator`, `sid-hash` and `expires`. Raw cookie IDs and raw
Session IDs are never stored. Startup loads at most 10,000 valid live sessions
and removes expired entries. Successful joins await the file write. Write failures
warn and retain the current sessions in memory. Codes are never persisted.

The supplied Compose file mounts `/data` **only in Caddy**, not in the tracker.
The default deployment leaves `POPPY_SESSION_DIR` unset, stays in memory and loses
sessions on restart. To enable persistence, mount a persistent directory at `/data`
in the tracker service, make it writable by its `node` user (UID 1000), and set
`POPPY_SESSION_DIR=/data`. Do not share Caddy's certificate volume. Multiple
replicas still need affinity or an external shared store; this file supports
one tracker process. Without an explicitly configured writable directory, there are no session file writes.

When enabled, every request beneath `/poppy/`, including unsupported methods and paths, writes
one stdout line starting with `poppy ` followed by JSON. It contains time, method,
path without query, status, truncated IP (/24 or /48), user-agent, header presence
booleans, selected **unverified** JWT claims, hashed Session ID/JTI and code,
and verification diagnostics when verification ran. Decoded claims are diagnostic
only. Never log request bodies, response bodies, full tokens, codes or cookies in
a reverse proxy. These logs still contain personal metadata; set retention for
the field test accordingly. Existing `/health` token protection also protects
`poppy` counters: joinPages, authorizeRequests, authorizeVerified,
authorizeRejected by error, joins, sessionHits, sessionUnknown (cookie present,
id absent from the live store), and sessionHitsByRoute with events (`/e`) and
pings (`/d`). Successful joins and Poppy-labelled tracker requests log
`sid-hash` and operator. Each labelled request writes one `poppy` JSON line with
route and status; its IP is truncated to /24 or /48. These hashes are local
diagnostics and are not part of the analytics payload.

See [RUN.md](../RUN.md) for local and deployed validation.
