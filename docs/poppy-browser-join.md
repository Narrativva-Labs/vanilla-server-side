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
is forwarded to the analytics destination.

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

Code and session stores are process-local, capped at 10,000 entries each. Expired
entries are swept every minute and on store operations. Restarting loses all
joins. Multiple replicas require affinity for the full flow and later tracker
hits. Sessions expire after 24 hours; their cookie is a bearer credential and
should be scoped to the narrowest shared domain. There is no persistence or
account authorization.

When enabled, every request beneath `/poppy/`, including unsupported methods and paths, writes
one stdout line starting with `poppy ` followed by JSON. It contains time, method,
path without query, status, truncated IP (/24 or /48), user-agent, header presence
booleans, selected **unverified** JWT claims, hashed Session ID/JTI and code,
and verification diagnostics when verification ran. Decoded claims are diagnostic
only. Never log request bodies, response bodies, full tokens, codes or cookies in
a reverse proxy. These logs still contain personal metadata; set retention for
the field test accordingly. Existing `/health` token protection also protects
`poppy` counters: joinPages, authorizeRequests, authorizeVerified,
authorizeRejected by error, joins, sessionHits.

See [RUN.md](../RUN.md) for local and deployed validation.
