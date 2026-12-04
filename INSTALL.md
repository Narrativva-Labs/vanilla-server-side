# Install Vanilla Server-Side

By František Bujnovský. You need a domain, access to its DNS settings and a Google Analytics account. The software is free; you pay your chosen server provider. For scale: Hetzner lists [cloud servers](https://www.hetzner.com/cloud/) from € 5.99 a month without VAT, read on 2026-11-06. The install script took about 100 seconds on a clean test machine in CI, without DNS waiting. How long a first setup takes a beginner: Not verified. Each website operator runs their own server.

Want to see it working first? With Node 22.12+ within 22.x, 24.x, or 26+, `npm ci && npm run demo` runs everything locally with no account. Docker uses Node 26. See the [README](README.md#try-it-first). For how it works, see the [technical overview](docs/technical-overview.md).

## 1. Create a separate Google Analytics property

Leave the existing Google Analytics tag and GTM container unchanged.

In Google Analytics, open Admin -> Create -> Property. Name the new property so you can distinguish it, choose its timezone and create a Web data stream for your website. Copy its Measurement ID (G-...). **This must be a second property, never the one used by your normal Google tag.** You can compare their reports later. Do not install another Google tag for the second property.


## 2. Get a small server

Choose a VPS with Ubuntu 24.04 LTS and at least 1 GB RAM. Hetzner, DigitalOcean and OVHcloud are common options; choose a location and plan appropriate to your needs. Use a fresh server, with SSH access enabled. Your provider shows its public IPv4 address and login instructions in its control panel.

Allow inbound TCP ports 80 and 443 for HTTPS setup and requests, and port 22 for SSH in the provider firewall. Do not open port 3000. Avoid installing other web servers on ports 80/443.

## 3. Connect over SSH

On Mac, open Terminal (Applications -> Utilities). On Windows, open PowerShell or Windows Terminal. Replace SERVER_ADDRESS with the address shown by your provider:

```sh
ssh root@SERVER_ADDRESS
```

Some providers supply an ubuntu user instead of root: use their instructions. Check the first connection's host fingerprint against the provider console before accepting it. Enter the password or use the SSH key selected during server creation. Password entry may show no characters. Once connected, commands run on the VPS, not on your own computer.

## 4. Point DNS to the server

Choose a subdomain for the tracker. This guide uses kx7qpa.example.com as a placeholder; any name works. A neutral random name lowers the chance of a filter list match but guarantees nothing, and first-party does not mean unblockable ([details](docs/technical-overview.md#content-blockers)).

In your domain provider's DNS panel add an **A** record named kx7qpa, pointing to the VPS IPv4 address. For a website at www.example.com this gives kx7qpa.example.com. Use DNS-only mode, without a CDN proxy, for this setup. Remove conflicting A/AAAA records for that subdomain.

The tracker and website should share the same parent domain. Do not use a provider-owned server hostname. On your computer, check propagation:

```sh
nslookup kx7qpa.example.com
```

The result must show your VPS address. DNS changes can take time. The installer checks the A record against the server's public IPv4 address; if detection fails, check your provider panel and networking, then rerun.

## 5. Install

No release is tagged yet: installation and `./update.sh` follow the default branch.
Record `git rev-parse HEAD` before deployment and updates; rollback instructions are
[below](#updates-and-maintenance). There are no maintained release branches.


In your SSH session:

```sh
sudo apt-get update
sudo apt-get install -y git
git clone https://github.com/Narrativva-Labs/vanilla-server-side.git
cd vanilla-server-side
./install.sh
```

The installer uses root or sudo. It supports Ubuntu and Debian, installs Docker Engine and Compose from [Docker's official package repository](https://docs.docker.com/engine/install/ubuntu/). It then asks for:

1. Tracker domain, without https:// (kx7qpa.example.com).
2. Website origin, with https:// and no path (https://www.example.com).
3. Measurement ID from the second property.

The tracker waits for analytics permission for full events and cookies. With denied consent or a readable undecided banner it sends cookieless event pings, described in the [README](README.md#consent). To turn it off, set `DENIED_PINGS=off` in .env and rebuild as described below. Choose and disclose the appropriate behavior for your site.

| Setting | Values / default | Effect on denied pings (`/d`) |
|---|---|---|
| DENIED_PINGS | on (default), off | Off disables all cookieless pings |
| DENIED_PING_IP | full (default), truncated, off | Full visitor `_uip`; IPv4 /24 or IPv6 /48 (mapped IPv4 uses /24); or omit `_uip`. Off uses collector-server geography; truncation reduces precision |
| DENIED_PING_USER_AGENT | on (default), off | Browser User-Agent, or fixed neutral `User-Agent: unknown` with no browser/device dimensions from UA |

Set these in .env and rebuild the tracker. Invalid values stop startup. Agent verification and labels remain independent; internal rate limiting and deduplication retain the real IP. Full consented `/e` events are unchanged.

To send through Google's [EU collection endpoint](https://developers.google.com/analytics/devguides/collection/protocol/ga4/reference), set `GA4_REGION=eu` in .env after installation and rebuild as described below. Leave it empty for the default endpoint.

The tracker sends page views, final engagement time, up to three optional Visitor Verdict class updates per document, and the events named in `TRACKED_EVENTS`. Omit that setting to use the list in [.env.example](.env.example): common ecommerce events plus `generate_lead`, `sign_up`, `login` and `search`. To change it, set `TRACKED_EVENTS` in .env to a comma-separated list, which replaces the default, and rebuild as described below. An empty `TRACKED_EVENTS=` fails startup; omit it to use defaults. Other events are ignored. `page_view` is automatic and must not be listed.

Vanilla reads events straight from `dataLayer`, not from your GTM tags. It also reads `gtag("event", …)` commands, except those with `send_to`, which are meant for one destination (plugins for Google Ads or Merchant Center send their own `page_view` and `view_item` this way). An event must already carry its final GA4 name and parameters there: if the site pushes `order_complete` and a GTM tag renames it to `purchase`, the regular property gets a purchase and Vanilla gets nothing. A working example:

```js
dataLayer.push({
  event: "purchase",
  ecommerce: {
    transaction_id: "1001",
    value: 1250,
    currency: "CZK",
    items: [{ item_id: "sku-1", item_name: "Book", price: 1250, quantity: 1 }],
  },
});
```

The installer generates a signing secret, writes .env with owner-only permissions, checks DNS, starts the services and waits up to three minutes for HTTPS, including health request timeouts. Caddy obtains and renews certificates. Rerunning preserves .env. For manual changes, run sudo nano .env then sudo docker compose up -d --build. Never share or commit .env.

The installation is tested on a clean Ubuntu in CI, on x86 and ARM servers: first install, a second run that keeps .env, and an update. The certificate and public DNS are not verified there. The live test sites use nginx, not the default Caddy setup. A real Let's Encrypt certificate obtained through this installer has not been tested; see [verification limits](docs/verification.md). On 2026-11-17 a minimal Ubuntu 24.04 on ARM, without git or Docker, went through the steps above in a local container up to `docker compose up`; the build then failed on the container's nested file system, so that run is not a completed installation.

The installer sets COOKIE_DOMAIN to the hostname of SITE_ORIGIN with a leading www removed. The tracker must be that domain or any subdomain of it. For https://www.example.co.uk, both example.co.uk and kx7qpa.eu.example.co.uk work; the cookie domain stays example.co.uk. For https://eu.example.com, use kx7qpa.eu.example.com (a tracker at kx7qpa.example.com is outside the derived cookie domain). An incompatible domain stops installation with advice. The installer preserves this configuration when rerun.

## 6. Add the script once

Copy the script tag printed by the installer into your website's head or your CMS's global header field:

```html
<script async src="https://kx7qpa.example.com/s.js"></script>
```

Replace the example domain. Keep `async`: with `defer`, a tracker server that was switched off held `DOMContentLoaded` and the cookie banner for 75 seconds (Chromium on macOS, measured 2026-11-10), because the browser waited for the connection to time out; with `async` the page did not wait at all. If the site has a Content Security Policy, allow your tracker origin in script-src and connect-src. Keep your existing GTM and regular analytics tag unchanged.

### WordPress

Theme files are replaced by updates, so use a header code plugin instead, for example [WPCode](https://wordpress.org/plugins/insert-headers-and-footers/), and paste the tag into its header box.

### Check your purchase event

Place a test order. On the thank-you page, open the browser console and run:

```js
dataLayer.filter((item) => item.event === "purchase");
```

You should see one item with `transaction_id`, `value`, `currency` and `items`, directly or inside `ecommerce`. If it is missing or has another name, Vanilla will not measure it, even when the regular property shows the order. That needs a change on the site or in its plugin, not in Vanilla.

## Connect your consent banner

Full events on `/e` require analytics_storage to be granted. With `DENIED_PINGS=on` (default), `/d` sends cookieless pings for page_view and allowed events when analytics consent is denied or a supported banner is still undecided. Use your banner's actual choice; do not grant consent merely because the tracker has loaded.

Cookiebot, CookieConsent by Orest Bida, CookieYes and the Shoptet cookie bar are read automatically. Complianz in GTM mode and other banners installed through a GTM template are not supported. A Shoptet store with the cookie bar turned off stays undecided, so nothing is sent there. For CookieConsent custom categories, add data-cc-analytics-category="stats" and optionally data-cc-ads-categories="ads,marketing" to the script tag.

If your banner already issues direct Google consent commands into dataLayer, Vanilla reads them too. Otherwise connect its callback to a command like this, using the actual choice:

```js
window.dataLayer = window.dataLayer || [];
function gtag() { dataLayer.push(arguments); }
// Example after the visitor accepts analytics but declines advertising:
gtag("consent", "update", {
  analytics_storage: "granted",
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied"
});
// On withdrawal send analytics_storage: "denied" plus the actual ad choices.
```

Decisions merge per purpose. A banner that has decided beats any Google `default`, including a regional one. A Google `update` beats what the banner reports when it is first read at load. After that the newest decision wins: a later change in the banner replaces an older `update`, and a later `update` replaces the banner's choice. An undecided banner changes nothing. Without a supported banner, a regional default stays unresolved until a direct update. GTM's internal consent API alone is not readable by this tracker. Full events pushed before the visitor decides wait in RAM, at most 50 per page and up to 30 seconds each, and go out only after a grant; an event older than 30 seconds, a refusal or leaving the page discards them. Separate cookieless copies can already have left through `/d` before that decision.

After denial the tracker requests deletion of its cookie and clears pending analytics. The normal tag has its own consent handling.

## 7. Verify

Open https://kx7qpa.example.com/health. It should show ok, Google delivery counters and `botsLabelled` (plus legacy `botsFiltered`). With no consent signal at all, counters should not increase and no vanilla_session cookie should be set. With consent denied or a readable undecided banner, the automatic page view and each allowed event raise `sent` via cookieless pings, and no vanilla_session cookie is set. A readable banner sends immediately; a Google default alone waits its `wait_for_update` (0 when omitted, at most 2 seconds). Accept analytics, navigate pages and send a test ecommerce event if available. Inspect the HttpOnly cookie in browser developer tools under Storage/Application; JavaScript cannot read it. Withdraw consent and verify deletion.

In the **second property**, open Reports -> Realtime. Then use DebugView with a temporary event carrying debug_mode:

```js
dataLayer.push({ event: "generate_lead", debug_mode: true });
```

Send that only after the required consent, remove debug flags after testing, and check development/internal traffic filters if events are missing. Use an ordinary browser for this test: headless browsers and tools such as Lighthouse identify themselves in their User-Agent and are labelled as automation by default. Ordinary reports take longer than Realtime and reports can differ from the regular tag. A successful /health delivery counter proves only Google's HTTP acceptance.

## Optional: import conversions into Google Ads

This needs a Google Ads account and an ad click with both `ad_storage` and `ad_user_data` granted, so your banner must send them. A conversion credited to a real ad click: Not verified yet.

1. In the **second property**, open Admin -> Events and mark the event to import as a key event. Vanilla filters nothing out of it; see the note below on agents and automation.
2. In Google Ads, keep auto-tagging on, so that clicks carry `gclid`.
3. In the **second property**, open Admin -> Product links -> Google Ads links and link your Ads account. Do not link the regular property for this.
4. After the event has been collected, import it in Google Ads under Goals -> Conversions -> New conversion action -> Import -> Google Analytics.
5. If the regular property already imports the same conversion, set this one as secondary, or it counts twice.

Update your privacy text first: Google's role differs between Analytics and Ads, as Google's [list of services](https://business.safety.google/adsservices/) shows.


Vanilla only labels traffic: nothing is held or excluded by default. An imported key
event, a lead or a purchase, includes conversions made by agents and automation, with
their vv_type and vv_detail in GA4 but not filtered from the import. Filtering them for
Ads is an optional choice: for example, send only qualified leads from the backend/CRM
using [offline conversion import](https://support.google.com/google-ads/answer/2998031)
or [enhanced conversions for leads](https://support.google.com/google-ads/answer/11021502).
GA4's UI rules are calculated client-side and do not apply to Vanilla's server-to-server
hits ([GA4 limits](https://support.google.com/analytics/answer/10085872)).
The [conversion guidance](https://github.com/Narrativva-Labs/visitor-verdict/blob/main/docs/conversion-guidance.md)
describes optional routing rules.

## What to disclose

Use this as a factual base for your privacy text, not as legal advice.

- **With analytics consent:** your server stores the `vanilla_session` cookie and receives the events. Google receives them with the visitor's IP address and `User-Agent`.
- **Verified browser labels (when verdict echo is enabled):** only with analytics consent, eligible full-event responses store a bounded verified operator/type/purpose/method and proof-limited TTL plus timestamp in `sessionStorage` (`vanilla.verdict.v1`, at most 30 minutes). Withdrawal deletes this key. Denied pings never write it. Fresh stored labels can be restored immediately on the next page; these are traffic labels, not authentication credentials.
- **With ad consent too:** Google also receives `gclid`, `gbraid` or `wbraid` from the landing page.
- **Without consent:** with `DENIED_PINGS=on` (default), the automatic page view and each allowed event send a cookieless ping. A readable banner, including an undecided one, sends immediately; a Google denied default alone waits only `wait_for_update` (0 when omitted, capped at 2 seconds). With no signal nothing is sent. Google receives the full visitor IP (`_uip`, unless DENIED_PING_IP changes it), browser `User-Agent` (unless DENIED_PING_USER_AGENT=off), allowlisted value, currency and Visitor Verdict fields, cleaned page URL/path, referrer/UTM values, title, language and screen size. Items, transaction IDs and custom event parameters are omitted. No persistent identifiers are used; client/page IDs have random components and last only for the page. session_id is the Unix second of the first ping (not random) and can collide across visitors. Group pings by batch_page_id, never ga_session_id. No cookie, click ID or `user_data` is sent. Pings never retry; `page_engagement` is excluded. Disclose IP and event parameters in your privacy notice. Tests: `tests/denied-events.test.ts`.
- **Compared with the Google tag:** in Advanced Consent Mode the Google tag also sends denied pings; Vanilla restricts custom parameters to a fixed allowlist, adds vv_type/vv_detail (traffic type and verification evidence, no identifiers) and an optional dedicated traffic_class update, removes click IDs and sends no exit engagement hit. With Basic Consent Mode (Google tag blocked until consent) set `DENIED_PINGS=off`, otherwise Vanilla sends more than the Google tag. See [Compared with the Google tag](README.md#compared-with-the-google-tag).
- **Labels on pings and full events:** the server derives vv_type/vv_detail, even with verification off and no browser detector, subject to outgoing parameter/body budgets. Browser traffic_class/traffic_phase/traffic_agent are optional inputs to Vanilla; those and the four old agent_* fields are stripped from ordinary Google events. The dedicated traffic_class update forwards the three validated browser fields beside the vv labels. The optional browser detector uses minimal sessionStorage. Disclose the combined labels as traffic and operator evidence, distinct from a visitor identity.
- **IP address on your server:** the collector keeps it in memory for the rate limit, removes it within two minutes and does not log it. The default Caddy setup has no access log. With your own proxy, check its logs and how long it keeps them.
- **What cleaning does not do:** it removes credentials, fragments and query parameters other than `utm_*`. It does not touch URL paths, UTM values or page titles, so check that yours hold no personal data, for example an email in a path. Avoid calling the ping anonymous in your privacy text unless you checked this.

`DENIED_PING_IP=full` (default) forwards the full visitor IP as `_uip`; `truncated` zeros the last IPv4 octet (/24) or keeps only the first 48 IPv6 bits (/48), treating IPv4-mapped IPv6 as IPv4; `off` omits `_uip`, so Google geolocates the collector server. Truncation reduces geographic precision. `DENIED_PING_USER_AGENT=on` (default) forwards the browser User-Agent; `off` sends the fixed neutral `User-Agent: unknown` instead, with no browser/device dimensions from that header. An explicit neutral value prevents native fetch from sending its default `node` User-Agent and reveals no runtime version or server identity. These options affect only `/d`; verification still uses the incoming IP and headers, rate limiting retains the real IP, and labels and deduplication are unchanged. `DENIED_PINGS=off` disables all pings.

## If something fails

- Installer says DNS mismatch: check the A record, public IPv4 and DNS propagation; remove stale AAAA and disable DNS proxying.
- HTTPS is not ready: check ports 80/443 in both server and provider firewalls, DNS and competing web servers. Run sudo docker compose logs --tail=50 caddy.
- No events: check the script loads, consent callback, exact SITE_ORIGIN (including www), browser network /e requests and the second property's Measurement ID. If `botsFiltered` rises on /health, the test client identifies itself as automated.
- Console warning "No resolved analytics consent": the tracker found neither a Google consent command nor a supported banner. With no readable signal it stays silent; a supported readable banner waiting for the visitor can send `/d` pings while `/e` waits for a grant.
- Cookie absent after grant: check both hosts are HTTPS and COOKIE_DOMAIN covers both; use sibling hosts under your own domain.
- HTTP 429: the collector limits each IP to 1,200 requests/minute and 100 simultaneous deliveries, with 300 simultaneous deliveries globally. Check for repeated script installs or an event loop. Ordinary events are sent one at a time with up to three attempts (one initial send and two retries); cookieless event pings, class updates and final engagement time are never retried. Several event pings can be in flight at once. Measured on the live server on 2026-11-08 with real Chromium: 10 visitors at once behind one address, 0 refusals; with the earlier limit of 10, 5 visitors at once lost 4 of 14 pings to 429. With 30 simultaneous deliveries per IP, 28 visitors at once lost the ends of their funnels (2026-11-10), so the limit was raised on 2026-11-12.
- Google errors: run sudo docker compose logs --tail=50 tracker. Check outbound HTTPS and the Measurement ID. Logs omit visitor details. Google refuses more than 16 KiB of event data (about 130 items); the log then says how many items were left out of the purchase. Raw JSON payloads over 64 KiB are dropped by the browser (or rejected by the collector for direct requests) before the 16 KiB item trimmer; this does not guarantee delivery of arbitrary oversized events. To follow individual `/e` requests, set `LOG_EVENTS=on` in .env and rebuild: each writes one line with its name (or `?`), HTTP answer and outcome (`sent`, `retry`, `dropped`, `duplicate`, `bot`, `withdrawn`, or `-` if rejected before delivery), without visitor values. `/d` pings are excluded from LOG_EVENTS. Turn it off again when done. HTTP acceptance does not prove processing: verify the event and session source in the second property.
- Docker package conflict on an existing machine: follow the official Docker instructions for [Ubuntu](https://docs.docker.com/engine/install/ubuntu/) or [Debian](https://docs.docker.com/engine/install/debian/) before rerunning; use a fresh VPS if unsure.

## Updates and maintenance

From the repository folder run:

```sh
./update.sh
```

It requires a clean tracked checkout on a branch, backs up .env privately, pulls only a fast-forward update, refreshes the Caddy and Node base images, rebuilds the tracker and waits for healthy containers. Git runs as the checkout owner; only Docker and the handling of .env, which the installer creates as root, are elevated when required. Verify the public /health endpoint and Realtime afterward. Keep a secure off-server backup of .env and your domain/provider access. Backups contain secrets; never attach them to support messages. Changing COOKIE_SECRET invalidates existing visitor cookies.

Before updating, record `git rev-parse HEAD`. To roll back, run `git checkout` with that revision, restore the matching private .env backup if its format changed, then run `sudo docker compose build --pull tracker && sudo docker compose up -d --wait --wait-timeout 180`. That leaves the checkout off its branch, and `./update.sh` stops until you run `git switch main`. Never roll back by deleting Caddy volumes.

**Update order for `traffic_agent`:** update the collector before any browser gets the new
s.js. An older collector does not reserve `traffic_agent` and forwards it to GA4 as an
ordinary event parameter (using one of the 25 slots). A single default install rebuilds both
at once with `./update.sh`; with several collector instances, or a cached or self-hosted copy
of s.js, roll out every collector first and the tracker after that (s.js is cached for 300 s).

Install Ubuntu security updates regularly and reboot when required. Docker and Caddy restart automatically. Logs rotate to three 10 MB files per service. Application logs omit visitor values, but Caddy may include client and request metadata in error logs when proxying fails. Restrict server access, set a retention policy appropriate for your disclosure, and check disk space with df -h.

If the VPS goes down, the original GTM measurement continues. Vanilla events during downtime can be lost: there is no durable queue or backfill. Restart the VPS or run sudo docker compose up -d; if replacing the server, clone again, restore .env, update DNS and rerun ./install.sh. Do not delete Caddy volumes during routine updates; they hold certificates.

The project does not provide a hosted service or legal compliance guarantee. Document what you collect, including IP forwarding for geography after consent, and select consent rules appropriate to your site.

## Custom reverse proxy

Outside Docker, set `NODE_ENV=production` to enable forwarding-header handling.
Forwarding headers are honoured only from proxy peers allowed by `TRUST_PROXY`
(production default `loopback,uniquelocal`; see `TRUST_PROXY` under Agent verification). A public
peer cannot set the client address. Sanitize forwarding headers at the proxy, keep the
collector port private, and narrow `TRUST_PROXY` to your proxy's address when other
private hosts can reach the collector. Without production mode, req.ip is the direct peer address.
Fastify uses `X-Forwarded-For`; for a single host nginx proxy, set
`proxy_set_header X-Forwarded-For $remote_addr;`. With host nginx forwarding to a
Docker-published `127.0.0.1:PORT`, the container typically sees the Docker bridge
gateway as its peer. That address is covered by `uniquelocal`, not `loopback`.
When narrowing `TRUST_PROXY`, use the actual bridge gateway/subnet rather than
`127.0.0.1`. Without production mode or an explicit `TRUST_PROXY`, forwarding
headers are not trusted; `X-Real-IP` alone does not set `req.ip`.

Optional Node listener settings are PORT (default 3000, integer 1–65535) and HOST
(default 0.0.0.0). These do not update the default Compose healthcheck or Caddy upstream.

## AI agent verification (optional)

With `AGENT_VERIFICATION=on`, /e and /d label verified operator evidence from
Visitor Verdict. The default is off. Every eligible event gets vv_type/vv_detail,
even with verification off and no browser detector: `unclassified` / `none|-|-|-|-|-`.
They count toward the 25-parameter limit after automatic/ecommerce fields and before
custom site parameters; the 16 KiB body trimmer removes items first, then detail, then type if still oversized. This labels traffic; it does not itself
withhold anything or change consent. **unverified ≠ human**.

Only JavaScript-executing visitors normally reach verification. Obvious bot UAs,
including HeadlessChrome and ChatGPT-User, are labelled and forwarded by default.
`FILTER_OBVIOUS_BOTS=on` restores legacy dropping; `botsFiltered` then counts the
filtered hits, while `botsLabelled` counts obvious UAs admitted to labelling.
Registry entries are capabilities, not observed coverage.
Live signature capture has been confirmed only for the ChatGPT agent (OpenAI);
other signing configurations have no captured live request here. See the
[measured sample and limits](README.md#ai-agent-verification-optional).

### Operator capabilities

**Kimi registry evidence (checked 2026-11-21):** Kimi publishes identical IP prefixes
for `kimi-user`, `kimibot` and `kimi-searchbot`. An `ip_match` therefore proves
only the operator; purpose comes from the claimed UA token selecting the feed
and its purpose mapping. It does not independently verify that product role.


Capabilities below describe the bundled 0.8.2 registry, before
Vanilla's filter and cache requirements. Reverse DNS is off in Vanilla.
A published IP match is network evidence, not cryptographic request authentication.

| Evidence available | Operators / routes | Local live signature capture |
|---|---|---|
| HTTP signature | OpenAI ChatGPT cloud browser | Yes, one header-capture run (32 requests) |
| HTTP signature configuration, not captured here | Google hosted agent (experimental, label `g`, only some requests signed), DuckDuckGo, Manus, Meta Muse (`muse.ai`, signs only part of its requests); some identities are provisional | No |
| HTTP signature of an intermediary (signing infrastructure, not the agent) | Browserbase (`browserbase`), Kernel (`kernel`), Cloudflare Browser Run (`cloudflare_browser_run`), Shopify Cloudsurf (`shopify_cloudsurf`): purpose `intermediary` | No |
| Published IP/SAIL feeds | OpenAI fetchers/crawlers; Google mapped agent/fetcher/crawler tokens; Anthropic (Claude-Agent uses SAIL); Perplexity; DuckAssistBot; Apple; Microsoft; Mistral User/Index; Kimi; Common Crawl; Seznam; Naver | No additional signature captures |
| Configured static IPs | Kagi | No |
| rDNS only, inactive here | Baidu, Petal, Yandex, Amazon Ads | No |
| Claim only | Meta crawlers (meta-externalagent and others), Amazon crawler family, You.com, Sogou, ByteDance, DeepSeek, Zhipu, Shenma, 360, Diffbot, Timpi; Mistral Training; Microsoft AdIdxBot/BingPreview/MicrosoftPreview/BingVideoPreview | No |

Amazon Bedrock AgentCore Browser is not supported yet: it signs only when a customer enables it and AWS documents no public key directory.

A recognized UA or an accessible key directory alone verifies no request. Signature
verification needs a valid covered request and usable cached key; IP evidence needs
a matching token and trusted source IP. [Server documentation](https://github.com/Narrativva-Labs/visitor-verdict/tree/main/server#operator-coverage-and-sources-checked-2026-11-20)
tracks the detailed sources and limits.

`TRACKER_DOMAIN` is the trusted external host, without a scheme/path. Use a bare
hostname with the default Caddy/Compose setup, which publishes only ports 80/443.
The Node collector accepts a port (for example `tracker.example:8443`) behind a
custom proxy; adapt Caddy and Compose port publishing if using that configuration. Both routes use cache-only verification:
a missing, expired or unavailable cache uses the available claim/browser evidence and starts
one background refresh. There is no wait for operator I/O or later backfill.
Key directories warm once at startup and refresh in the background (about every
270 seconds for no-store). Background directory/IP-feed fetches use a 3000 ms
per-fetch timeout, overriding the library default of 1000 ms. Failed refreshes retain valid cached data up to the hard
24-hour age limit, always honouring JWK validity/removal. Reverse DNS is disabled.

Startup prints `Agent verification on for <host>`. `/health` exposes
`agentVerification: { enabled, directoriesLoaded: "n/N", lastRefreshOk, counters, replay }`.
A loaded document is not proof of an active key. Last outcome is null before any
refresh completes and otherwise describes the most recent directory/feed refresh.
Directory, IP-list and SAIL refresh failures warn at most once per failing endpoint hostname per ten minutes, with only
that hostname and a short reason code; no visitor data or request URL is logged.
For example, a failed DuckAssist key-directory refresh names assistbot.duckduckgo.com,
without its path or query. lastRefreshOk describes
the latest completed refresh of any document, not whether all feeds are healthy.

Client-supplied vv_type, vv_detail and the old agent_verification, agent_operator,
agent_purpose, agent_claim, traffic_class, traffic_phase and traffic_agent names are
reserved and stripped from ordinary outgoing GA4 events. On the dedicated traffic_class event only, validated traffic_class/traffic_phase/traffic_agent are also forwarded beside vv_type/vv_detail. Priority within 25 parameters: GA4 automatic fields; ecommerce
fields (transaction_id, value, currency, items, tax, shipping, coupon and the other
ecommerce fields); vv_type; vv_detail; other site parameters. At the 16 KiB body
limit, remove the last items first, then vv_detail, then vv_type as a last resort, preserving revenue.

**Current installation reference (0.6.2 / verifier 0.8.2):** keep `FILTER_OBVIOUS_BOTS=off` unless deliberately enabling the legacy UA-based drop option. Startup warms 11 signature directories; compare `/health` with the bundled registry and allow HTTPS to all its directory URLs. The older version-specific examples below explain migrations, not current expected counts. Item trimming precedes detail and type trimming. Browser updates have three independent slots: final, agent and late suspicious; consent replay uses deduplication rather than a fourth slot.

GA4-imported Ads conversions do not automatically carry custom parameters into Ads custom variables. For supported direct-tag/import paths see the [Ads recipe](https://github.com/Narrativva-Labs/visitor-verdict/blob/main/docs/ad-platform-recipes.md#google-ads-a-custom-variable-on-the-existing-conversion).

## Visitor Verdict browser class (optional)

Load the [Visitor Verdict detector](https://github.com/Narrativva-Labs/visitor-verdict#pinned-direct-script-build)
with a plain script tag before s.js (or self-host its pinned build). Vanilla never
loads it. It reads the frozen window.__visitorVerdict snapshot when sending a hit:
only class, phase and the optional page-marker operator are sent to Vanilla, as
traffic_class, traffic_phase and traffic_agent, on both full events and denied pings; the
server uses them in vv_type/vv_detail. Ordinary events omit these raw fields in GA4; the dedicated traffic_class event includes the whitelisted fields. Values
must match exactly: classes human, suspicious, automated, declared_agent; phases initial,
final, agent; operators openai, anthropic (Visitor Verdict 1.1 and later, only when its page
marker identified an in-browser agent). Unknown values are dropped in the browser and
again on the server; phase only counts with a valid class, the operator only with
declared_agent. `openai` comes from OpenAI's agent overlay (confirmed in the ChatGPT desktop app's Chrome
plugin); `anthropic` from legacy markers or the experimental Claude in Chrome 1.0.107 host-shape check (`dom_host`). The closed shadow content is not read. Host-shape matches are unverified and can have false positives; see the detector experiment.
Vanilla also subscribes to the detector's traffic_class pushes. Vanilla 0.6.0 sends up to three lightweight
updates per document: one `final` if the final class differs from the class on the first ordinary
hit, or if final is not `human`; and one `agent` whenever the detector publishes that phase.
Human → human sends no extra event. The phase slots are independent in either order, with no
priority filter. Visitor Verdict 1.6.0 additionally supports one late human → suspicious
escalation (`traffic_phase: 'final'`, `traffic_replay: 'late'`), with its own document slot.
It must raise the last sent or pending class. Duplicates and same/lower classes are dropped;
all following hits retain the higher class, including ecommerce. Verified server agents keep
priority (B7), and consent replays remain deduplicated. Older detectors remain compatible.
No .env change is required. Update the collector before refreshing s.js.
Duplicate phases do not send again. SPA routes and BFCache restores retain the
limits. `initial` and unphased legacy publications remain passive, even if manually listed.

Parameters are limited to traffic_class, traffic_phase, optional whitelisted traffic_agent,
traffic_agent_claim, traffic_replay (`consent` or `late`; unknown values are stripped), and
page_location/page_title/page_referrer using the same URL sanitation and consent/redaction
rules as ordinary events. Score, version, signal codes, arbitrary payload, ecommerce, user_data
and agent_* fields are excluded. Standard request identity/consent metadata remains.
A consented keepalive request waits behind the first ordinary event response/session bootstrap,
including startup replay and hidden-page updates. Cookieless pings start after their page ping
and share its transient page identity, without a cookie bootstrap. A slow or retrying first page view can therefore delay
an update until after exit; this avoids a cookie/session split and reversed hit order. Updates
are best effort and never retried once attempted. Browser shutdown, network or collector errors
can lose them. Concurrent engagement/analytics requests share the browser's 64 KiB in-flight
keepalive budget. Browsers without fetch keepalive support can cancel on exit. Queued events
expire (ordinary delivery queue: 30 seconds; collector timestamp window: 72 hours); a full
update waiting for consent beyond the timestamp window is dropped, without using its phase slot.

Consent follows ordinary rules: no signal sends nothing, pending decisions keep a full copy
in memory, a grant allows `/e`, and denied/banner pings use `/d` only when enabled, without
cookies, click IDs or user_data. An undecided banner can send `/d` and later `/e` after grant,
as for other events; each transport permits one update per phase. A refusal with pings off,
withdrawal, expired waiting entry or queue eviction does not consume an unsent phase slot.
There is no automatic resurrection of discarded publications: a later valid publication may
use the free slot. Withdrawal retains existing suppression rules. The collector validates fields
again and retains the strongest session label (denied pings: page memory). No backfill.

For a custom layer configured before s.js, set `visitorVerdictConfig.dataLayerName` in the head.
If GTM configures the detector later, select that same name on s.js itself:

```html
<script async src="https://kx7qpa.example.com/s.js" data-vv-layer="verdicts"></script>
```

The default dataLayer needs no attribute. A custom layer must have a finite nonnegative integer
length and a callable push, as in the detector. The attribute selects the subscription at load;
a later different config or replacement layer is not dynamically intercepted. Ordinary events
still read the frozen snapshot regardless of layer.

Upgrade order and compatibility:

- Deploy the collector first, then refresh s.js, then the optional detector. A new tracker with
  an old collector can receive `400 event_not_allowed`; manually allowing traffic_class on that
  old collector forwards only vv labels, without the dedicated browser fields.
- Remove any previous manual `traffic_class` entry from `TRACKED_EVENTS` before upgrading an old
  tracker: its initial/unphased custom events are rejected by the new collector with
  `400 invalid_traffic_update`. The dedicated event is now automatic and independently allowed.
- A 1.1 detector works with the new tracker/collector, but final waits for its visible timer or
  pagehide. An unphased legacy detector supplies passive labels only.
- A 1.2 detector with an old tracker supplies passive labels; hidden final and one-document
  carry help later ordinary hits. No dedicated update is added by the old tracker unless the
  site explicitly configured it as a custom event.

The browser class works with verification off and is spoofable. The detector uses minimal
sessionStorage. Version 1.2.0 finalizes on the first visible-to-hidden transition by default;
`finalOnHidden: false` retains pause-on-hidden. Early final cancels unfinished Worker/Permissions
probes, ends TP/SY/NI observation for the rest of the document (including SPA routes), and can
leave TP history undecayed when trusted input comes only after return. Use false for sites that
need those observations; delaying the default would weaken the exit-time snapshot. Agent marker
watching survives hidden final until a match or pagehide. Suspicious carry (`CS`) labels one
following document without promoting or renewing itself. Early hits may lack a browser class.

### Waiting for the first class

By default (no attribute, or `0`) nothing waits: a hit sent before the detector has run reaches
GA4 as `unclassified`, and later hits cannot change it. When the detector loads after s.js, typically
from a GTM tag, add `data-vv-wait-ms` to the script tag:

```html
<script async src="https://kx7qpa.example.com/s.js" data-vv-wait-ms="1000"></script>
```

The first hits of the page then wait until the detector publishes its initial class
(window.__visitorVerdict, announced by its traffic_class event on its configured dataLayer) or
until the given time has passed, whichever comes first. Values are whole milliseconds, capped at
1000; invalid or negative values mean 0. The detector's final phase is never awaited.

The trade-off: collection of the first page view, and of events that would overtake it, starts up
to that many milliseconds later. Page rendering, the cookie banner and the site's own tags are not
delayed. The time counts only from the moment a hit could otherwise be sent, so a pending consent
wait (`wait_for_update`) runs first and is not extended. Consent is read when the hits leave,
event times stay the time of the event, and deletion requests after a refusal are never held.
Leaving or hiding the page releases held hits at once with keepalive requests, also denied
pings; a very short visit can still lose them if the browser ends the page first. Later pages
of the same document (SPA navigation, back/forward cache) do not wait again.

Recommended: `1000` only when the detector is loaded from GTM after the tracker. Leave it unset
without a detector, where the first hits would always wait the full time, and when the detector
loads before s.js with a plain script tag, where its class is already there and nothing waits.

## Analyst value dictionary

Register exactly **vv_type** and **vv_detail** as **event-scoped custom dimensions**.
Data API names: `customEvent:vv_type` and `customEvent:vv_detail`.

| vv_type | Meaning |
|---|---|
| human | Human-looking browser, without stronger evidence; masked automation can look the same |
| unclassified | No browser class or qualifying server evidence yet (replaces `pending` from 0.5.0) |
| agent_verified | Verified browser agent: Web Bot Auth signature (`user_directed` or `unknown` purpose) or IP-verified agent token (`Claude-Agent`, `Google-Agent`) |
| automation_verified | Verified intermediary platform; operator identifies infrastructure, not the downstream agent |
| crawler_verified | Verified IP/signature crawler or IP-verified user-directed page fetcher (`ChatGPT-User`, `Claude-User`, `Perplexity-User`, `MistralAI-User`, `Kimi-User`, Google user-triggered fetchers; `user_directed` is preserved in `vv_detail`) |
| bot_automation | Hard browser automation evidence |
| crawler_unverified | Unverified crawler or fetcher UA claim (including `meta-externalagent` and uncertain IP mismatch on a crawler/fetcher token) |
| agent_unverified | Browser `declared_agent` (also with a page-marker operator), unverified WBA `Signature-Agent`, unverified agent UA token (`Claude-Agent`, `Google-Agent`), or unmapped UA token (such as `Blueno`) |
| bot_suspicious | Soft browser evidence |
| bot_spoofed | Definitive invalid server signature or certain IP mismatch; active verified sticky evidence can take precedence |

Derivation uses the first matching rule: definitive crypto mismatch or certain IP mismatch (`bot_spoofed`);
verified intermediary (`automation_verified`); verified direct signature (`agent_verified`, or `crawler_verified`
if documented crawler purpose); verified IP match (`crawler_verified` for documented crawler/fetcher tokens,
`agent_verified` for documented agent tokens); automated browser (`bot_automation`); declared browser or
unverified WBA/agent/unmapped claim (`agent_unverified`) vs unverified crawler/fetcher UA claim
(`crawler_unverified`); suspicious browser (`bot_suspicious`); human browser (`human`); `unclassified`.
Token classes come from an explicit operator-documented registry (never suffix guessing). Verified unknown
purpose yields `agent_verified`: identity is established and `unknown` is preserved in `vv_detail`, without
inferring a user-directed role. A verified operator may still submit spam.

`vv_detail` is an operator-first string, at most 100 characters:
`operator|verification|purpose|claim|browser_class|browser_phase`.
Example: `openai|signature_valid|user_directed|signature_agent|human|final`.
There is no version segment. Missing segments are `-`; unknown operator is `none`.

| Segment | Values |
|---|---|
| operator | Registry operator ID (see capabilities) from verified evidence, else the browser page-marker operator (openai, anthropic) with declared_agent, or none; known operator retained within session together with the type that established it. A UA token or unverified Signature-Agent never names an operator |
| verification | signature_valid, ip_match, ip_mismatch, signature_invalid, no_signature, none, or - without server evidence |
| purpose | user_directed, crawler, intermediary (verified signing infrastructure such as Browserbase; the agent itself is not identified), unknown, or - without server evidence |
| claim | signature_agent, ua_token, none, or - without server evidence; dom_marker for a browser page marker or dom_host for experimental host-shape evidence; claims are untrusted |
| browser_class | human, suspicious, automated, declared_agent, or - |
| browser_phase | initial, final, agent (detector update after a page marker), or - |

Without stronger server evidence, browser classes map as follows:

| Browser input | vv_type |
|---|---|
| human | human |
| suspicious | bot_suspicious |
| automated | bot_automation |
| declared_agent | agent_unverified |
| none / missing | unclassified |

Two GA4 columns per site. With Vanilla or the server-side GTM template, register only `vv_type` and
`vv_detail`: the server's verdict. A site with only the browser detector in web GTM registers
`traffic_class` and `traffic_detail` (`agent|claim|phase|replay`, missing parts `-`; a final class
contains `|final|`): browser observations. The traffic_class event still carries the individual
traffic_* parameters for the collector, server containers and BigQuery; they need no dimensions.

Filter GA4 by `vv_type` **begins with** `agent_` for browser agents, `crawler_` for crawlers and
page fetchers, or `bot_` for automation, suspicion and spoofed signatures.
Filter `vv_detail` **begins with** `openai|` for OpenAI evidence.

Operator precedence: a verified signature or IP match (`signature_valid`, `ip_match`)
always supplies the operator; a page marker naming another operator is ignored, and the
marker never makes a hit verified. An invalid signature stays `bot_spoofed` with operator
`none`. Otherwise a declared_agent hit with a valid traffic_agent names that operator with
claim `dom_marker` (it replaces an unverified UA or Signature-Agent claim, so the claim
names the source of the operator) and stays `agent_unverified`, for example
`openai|no_signature|unknown|dom_marker|declared_agent|agent`. When stronger session
evidence supplies the type and operator, the hit's claim reverts to its own server claim, so
`dom_marker` only ever names the operator of that hit's marker. To count only verified
operators, require vv_type `agent_verified` or `crawler_verified` (per hit: verification
`signature_valid` or `ip_match`); a carried operator keeps the type that established it, so
`agent_unverified` with an operator always means a page marker. Leave out purpose
`intermediary` when counting the agents themselves. In Looker Studio create
an operator dimension with `REGEXP_EXTRACT(vv_detail, '^([^|]+)')`.

Every later hit retains the strongest `vv_type` observed in that session. Ranks are
`unclassified=0`, `human=1`, `bot_suspicious=2`, `crawler_unverified=3`, `agent_unverified=3`,
`bot_automation=4`, `bot_spoofed=4.5`, `automation_verified=4.75` (also legacy intermediary
`agent_verified`), direct `crawler_verified=agent_verified=5`;
fresh equal-rank evidence replaces the earlier type, operator and verified purpose.
A later intermediary cannot replace an active direct verified identity. Verified purpose
travels with the inherited operator, so unsigned Browserbase hits retain intermediary.
Verification, claim and browser segments still describe the current hit.
This is immediate memory-only state with separate 10,000-entry LRU budgets for
full events (client_id + session_id) and denied pings (page_id + client_id). `unclassified`
never enters memory. Fresh evidence gets at most 30 minutes, capped to proof expiry
for verified evidence; same-type/same-operator/same-purpose renewal never shortens active expiry.
A different verified operator gets only its own proof lifetime. Inherited lower-ranked
hits do not extend expiry. A detected replay overrides active verified evidence for
that hit without erasing it; malformed headers and other invalid signatures can
inherit active verified evidence.
No IP is retained in this state. State is cleared on server close/restart, and eviction
or expiry starts fresh. Nothing waits for later evidence and no hit is backfilled.
Missing labels after budget trimming or on historical hits are missing coverage.

The obvious-bot drop filter is **off by default**: requests are labelled and forwarded. Only `FILTER_OBVIOUS_BOTS=on` enables legacy UA-based dropping **before labelling and verification**. Matching requests never reach GA4, even if they could otherwise supply verified evidence. Dropped data cannot be reconstructed from exported labels.

### Enable in five steps
**Verifier 0.5.1:** optional local verdict evidence `header_mismatch` is a weak
Chromium header-consistency diagnostic. It is not a verification value and is not
sent in `vv_type` or `vv_detail`; it cannot create `bot_suspicious` or identify an
operator. Headers may be stripped by proxies/CDNs or altered by privacy policy.
Raw headers already reach verification; TRUST_PROXY continues to control the IP
boundary and unchecked forwarded headers never select the verification authority.
Kernel Agent (`kernel`), Cloudflare Browser Run (`cloudflare_browser_run`) and
Shopify Cloudsurf (`shopify_cloudsurf`) are verified signing infrastructure with
purpose `intermediary`, like Browserbase; they do not identify the customer's agent.
Example detail: `kernel|signature_valid|intermediary|signature_agent|human|final`.
No signed visitor requests have been captured locally for these three operators.
All five directory authority-binding proofs verify in owner-supplied live fixtures;
proofs do not cover the body, and runtime trust remains configured HTTPS URLs.
Historical verifier 0.5.0 expected nine directories; the current bundled 0.8.2 expects **11**. Use the current registry and health denominator, not historical counts. Add HTTPS egress to
`www.kernel.sh`, `web-bot-auth.cloudflare-browser-rendering-085.workers.dev` and
`cloudsurf.shopify.io`; each uses `/.well-known/http-message-signatures-directory`.
In that historical nine-directory setup, one blocked directory could leave health at 8/9; no hits are held or excluded. Earlier
5/6 examples describe version 0.4.1. Kernel keys are short-lived; cached expired keys
are never accepted. Both fresh/stale cache and per-hit validity limits still apply.



1. Edit .env: set `AGENT_VERIFICATION=on` and `TRACKER_DOMAIN=tracker.example`
   (use a bare hostname for the default Caddy/Compose setup, without a scheme/path).
2. Rebuild: `sudo docker compose up -d --build tracker` (use `sudo docker compose up -d --build` if TRACKER_DOMAIN also changed, to recreate Caddy with its new host).
3. Check startup output for `Agent verification on for <host>`.
4. Check `https://<host>/health`: enabled must be true; directoriesLoaded moves from
   0/N as warm-up finishes. lastRefreshOk=false or n<N calls for checking egress and
   the rate-limited host/reason warning. Hits are still forwarded immediately with available evidence; absent server
   evidence is not proof of humanity.
5. In GA4 **Admin → Data display → Custom definitions**, create the two event-scoped
   dimensions above. These use two of the [50 slots in a standard property](https://support.google.com/analytics/answer/14240153).

Allow outbound HTTPS for the bundled registry as needed:

**Current 11 startup directory hosts (verifier 0.8.2):** `agent.bot.goog`, `api.manus.im`, `assistbot.duckduckgo.com`, `chatgpt.com`, `check-bot.middle.network`, `cloudsurf.shopify.io`, `muse.ai`, `user-bot.middle.network`, `web-bot-auth.cloudflare-browser-rendering-085.workers.dev`, `www.browserbase.com`, `www.kernel.sh`. Allow HTTPS to their `/.well-known/http-message-signatures-directory` paths.

**Historical six-directory list (verifier 0.4.0), not the current egress checklist:**
`assistbot.duckduckgo.com`, `chatgpt.com`, `agent.bot.goog`, `www.browserbase.com`, `api.manus.im`, `muse.ai`.

**Upgrade from verifier 0.3.5:** 0.4.0 added provisional Meta Muse and raised startup
key directories from five to six. Allow HTTPS to
`https://muse.ai/.well-known/http-message-signatures-directory`; an egress block can
leave `/health` at `directoriesLoaded: "5/6"` and `lastRefreshOk: false`. No hit is held
or excluded by verification. Muse remains enabled by owner policy based on third-party
wire observations and a live directory; Meta has not confirmed the identity, and no
local request capture establishes it. A custom registry may omit this provisional entry.

**Verifier 0.4.1:** valid intermediary signatures cannot mask replay or invalid WBA
peers. Such a hit is `bot_spoofed` with no operator unless a direct signature verifies.
Replay overrides retained verified evidence for that hit only. Ordinary malformed/invalid
hits can still inherit active proof under the session rule above. Missing covered
signature members fail verification; lossy Decimal inputs remain indeterminate.
Browserbase uses the registry `intermediary` flag: its former `purposes` mapping and
`purposePolicies.browserbase` were removed in 0.4.0.

**IP-list/SAIL hosts, loaded on matching claims:** `www.kimi.ai`, `index.commoncrawl.org`, `search.seznam.cz`, `searchadvisor.naver.com`, `search.developer.apple.com`, `www.bing.com`, `mistral.ai`, `duckduckgo.com`, `openai.com`, `developers.google.com`, `claude.com`, `www.perplexity.ai`.
By default crawler claims are labelled and forwarded; only explicit legacy filtering can drop matching UAs before verification and labelling.
No visitor values are appended to these URLs. Key directories load at startup;
IP/SAIL feeds load as relevant claims arrive. Startup and misses never wait for egress.


### Anonymous hit counters

Use `/health` → `agentVerification.counters` to **measure your own share of verified agents and bots**
before choosing any routing rules. `since` is the process start time in ISO UTC.
All other leaves are nonnegative integers. State is fixed-size, memory-only and resets
on restart, without a reset endpoint or persistence. Each running process has its own
totals; after a restart start a new measurement interval.

`events` counts full `/e` events; `pings` counts cookieless `/d` pings separately.
Each group contains:

- `total`: deliverable hits whose outgoing request still carries vv_type, once per
  delivery attempt. Google delivery failures count; retries that reach this point count
  again. Duplicate events, rejected requests, disabled pings, obvious bots filtered
  before labelling, oversized dropped hits and hits whose vv_type was trimmed do not count.
- `byType`: one counter for each of the ten `vv_type` values (`unclassified`, `human`,
  `bot_suspicious`, `crawler_unverified`, `agent_unverified`, `bot_automation`, `bot_spoofed`,
  `automation_verified`, `crawler_verified`, `agent_verified`), after sticky session/page
  evidence is applied. These sum to `total`.
- `byVerification`: signature_valid, ip_match, signature_invalid, no_signature, none,
  and `cache_miss/unavailable`. The last bucket covers unavailable verification (including
  verification off or an exception), cache misses and unavailable evidence with no proof.
  Valid or invalid proof keeps its verification outcome. These sum to `total`.
- `evidence.signatureHeaders`: hits carrying any Signature, Signature-Input or
  Signature-Agent header, even empty or malformed. Presence is not proof.
- `evidence.uaClaim`: hits with a known UA claim token, using the verifier's token list
  and boundaries, including with verification off.
- `evidence.browserNonHuman`: hits with a valid suspicious, automated or declared_agent
  browser class. Missing, invalid and human classes do not increment this counter.

Evidence counters overlap; do not sum them to estimate a visitor count. Divide a
`byType` or `byVerification` bucket by its group's `total` for a labelled-hit share,
keeping full events and pings separate. A visit can generate many hits, and pings and
full events may describe the same page. The denominator excludes non-JavaScript
fetchers and filtered bots, so it is not a share of all HTTP requests or all visitors.
Counters store no hosts, IPs, UAs, identifiers, signatures, URLs or per-hit records.
Only the timestamp and aggregate integers are exposed under `counters`.

Since verifier 0.3.1, refresh callbacks carry the public endpoint hostname (no URL), and
`serverAgentTokens` exposes the claim-token list, so presence counting uses the same tokens
as verification.

Agent verification diagnostics can be restricted by setting `HEALTH_TOKEN`. When set,
`GET /health` includes `agentVerification` only with the `X-Health-Token` header matching
that value. Liveness and Google status remain available, so the Compose health check
needs no token. Tokens must be nonempty and have no surrounding whitespace.
All health responses use `Cache-Control: no-store`; configured tokens also set
`Vary: X-Health-Token`. Token digests are compared in constant time.

`agentVerification.replay` reports entries, total capacity (10000), per-operator
capacity (2500), saturation and exhaustion count. Signature lifetime is limited to
7200 seconds (ChatGPT agent signatures were observed at exactly 3600 seconds). An operator at its budget returns `none/replay_capacity_exhausted`;
live replay records are retained through signed expiry plus skew.

`TRUST_PROXY` accepts a comma-separated list of proxy IP addresses, CIDRs, or Fastify
range names. In production the default is `loopback,uniquelocal`; outside production
forwarding is disabled by default. The production ranges include private Docker bridge
peers used by Caddy in Compose. A public peer cannot assert the forwarded client IP.
Set an empty value to trust no proxies, or narrow the list to your proxy network.



Verifier 0.5.1 refreshes inactive Kernel keys asynchronously; missing/expired keys
are indeterminate, never proof of spoofing. The API verification is `none`; the
existing analytics label is `agent_unverified` (no `unavailable` vv_type exists).
Vanilla does not log or count `evidence`; collector POST requests skip header
consistency diagnostics. Neither evidence nor raw headers are sent to GA4.

Cloudflare Browser Run uses an exact workers.dev preview hostname. Corporate
firewalls may block it; a moved/released hostname needs a reviewed registry update.
HTTPS domain control, not authority-only directory proofs, protects directory bodies.
No actual signed visitor captures exist for the three added intermediaries.
For legacy `agent_verified`, the third `vv_detail` segment `intermediary` identifies
infrastructure (including QA/scrapers), and must be excluded from direct-agent totals.

Denied pings use a fixed parameter allowlist in the browser and collector: event name,
`page_location`, `page_referrer`, `value`, `currency`, and Visitor Verdict fields
(`traffic_class`, `traffic_phase`, `traffic_agent`, `traffic_agent_claim`, server-derived
`vv_type`/`vv_detail`). All other custom fields, items, transaction IDs and email fields
are omitted. Page title, IP and User-Agent remain context with unchanged defaults:
`DENIED_PING_IP=full`, `DENIED_PING_USER_AGENT=on`. URL cleaning keeps only `utm_*`
by default. `KEEP_QUERY_PARAMS=vvp` explicitly retains an additional test marker;
the default list is empty. `FILTER_OBVIOUS_BOTS=off` labels and forwards obvious
bot UAs; opt-in `on` restores legacy filtering.

Denied-ping `value` must be a finite JSON number (numeric strings are omitted), and
`currency` must match `^[A-Z]{3}$`. Browser-supplied `vv_type`/`vv_detail` never leave
on `/d`; the collector derives them. Only `dom_marker` and `dom_host` claims are
accepted from the browser on dedicated class updates; ordinary events omit claims.
`server_*` claims come only from verified server echo. `botsLabelled` counts deliverable
hits with an obvious bot UA and a final bot classification, once per attempt; dropped
hits and verified agents do not count.
The 16 KiB trimmer removes items first. If an event still exceeds the budget without
items, it removes `vv_detail`, then `vv_type`, as a last resort to preserve the conversion.

Current Vanilla 0.6.2 bundles verifier 0.8.2 (the platform-label migration began in 0.3.0). Verified platforms use `automation_verified`
(rank 4.75); direct agents and crawlers remain rank 5. Older `agent_verified` labels
with purpose `intermediary` retain the platform priority and echo compatibility.
Schema v1 sends infrastructure as `type: agent_verified` with `purpose: intermediary`,
so cached Vanilla 0.2.0 scripts still read it. Internally and in GA4 the type remains
`automation_verified`. Its browser publication remains `declared_agent` with
`server_intermediary` and the infrastructure operator. Current readers also accept
the transitional `automation_verified` response type. Browser evidence now
preserves `dom_host` versus `dom_marker` in vv_detail. The ten type counters include
`automation_verified`. Poppy remains disabled in Vanilla. Replay and malformed proof
are unverified evidence rather than spoofing; only definitive known-key crypto
mismatch produces `bot_spoofed`. See vendor/README.md for pinned source and integrity.

An active, unexpired direct `agent_verified` echo takes precedence in the browser:
infrastructure (including legacy intermediary echoes) and crawlers cannot replace
its storage record, server snapshot or publication. The guard uses the original receipt
or storage timestamp and proof TTL; after expiry a new platform/crawler proof can be
accepted. Withdrawal clears the guard with persistence. Browser `dom_host` evidence
can classify ordinary hits, but the separate `traffic_agent_claim` GA4 parameter is
sent only on `traffic_class` updates; it remains reserved on ordinary events.

### Unsigned claims and IP mismatch (0.4.0)

`FLAG_SPOOFED_CLAIMS=off` is the default. With `AGENT_VERIFICATION=on`, set it to
`on` to enable visitor-verdict-server 0.7.0 negative IP evidence. Only UA tokens
whose operator publishes a complete list qualify; initially these are OpenAI's
ChatGPT-User, OAI-SearchBot, GPTBot and OAI-AdsBot. A UA claim outside all that
operator's cached ranges, without WBA signatures, yields
`ip_mismatch` in segment 2 of `vv_detail`, for example
`none|ip_mismatch|unknown|ua_token|-|-`. This is IP-level evidence, not a
cryptographic identity check; no OpenAI identity is asserted. Unknown or missing
feeds remain unverified. Enabled startup also warms IP feeds; requests never wait
for the network. After ten minutes a negative check starts background refresh;
retained evidence is usable only until the library's hard cache age limit.

Fastify establishes `req.ip` using `TRUST_PROXY` and the nearest untrusted hop;
the collector passes `ipTrusted=true` for this adapter-established address.
Untrusted direct peers cannot override it with X-Forwarded-For. Trust only actual
proxies and ensure they set the real client address (nginx:
`proxy_set_header X-Forwarded-For $remote_addr;`). At deployment verify both the
proxy overwrite and restricted collector access; broad trust ranges that include
untrusted clients invalidate this assumption. Adapters with uncertain IPs must
pass `ipTrusted=false`: mismatch then yields `agent_unverified`, or
`bot_automation` when browser evidence is `automated`. IP certainty means an IP
from the trusted proxy path under the collector's `TRUST_PROXY` configuration
(or an explicitly direct socket connection).

Only a certain mismatch precedes browser `automated`. Certainty requires both a
trusted IP and a known last successful source refresh at most **2 hours** ago for
**every** operator IP list (`ipListsFresh=true`). The library records completion
of successful fetch and validation; reading/downloading a cache or a failed
refresh does not renew that timestamp. Missing, future or old metadata leaves
`ip_mismatch` unverified and starts background refresh without waiting. Such an
uncertain mismatch yields `bot_automation` for browser `automated`, otherwise
`crawler_unverified` for crawler/fetcher UA tokens or `agent_unverified` for agent/unmapped tokens. A certain mismatch yields `bot_spoofed` (session rank 4.5),
below direct verified identity (5) and verified infrastructure (4.75).
Exclusively non-WBA signatures (another tag, `ignored_non_wba`) behave as absent
signatures for IP matching and mismatch; mixed WBA, malformed and incomplete
signature headers still suppress mismatch. Sticky identity stays protected; current-hit detail still
reports `ip_mismatch`. The flag only labels traffic and does not block it.
Allow outbound HTTPS to the operator feeds and verify startup warming before
checking forged and real OpenAI requests.

### Migrating historical BigQuery data (before 0.5.0)

GA4 BigQuery rows exported before deploying Vanilla 0.5.0 (verifier 0.8.0) still contain legacy
`vv_type` values (`pending`, `agent_verified` for IP-verified fetchers, and `agent_unverified` for
unverified crawler/fetcher UA claims). Normalise historical rows alongside 0.5.0+ rows with a
cutover-gated `CASE`:

```sql
-- Set cutover_suffix to the YYYYMMDD date when Vanilla 0.5.0 (verifier 0.8.0) went live.
DECLARE cutover_suffix STRING DEFAULT '20261126';
DECLARE start_suffix STRING DEFAULT '20261101';
DECLARE end_suffix STRING DEFAULT '20261204';

WITH raw AS (
  SELECT _TABLE_SUFFIX AS table_suffix,
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'vv_type' LIMIT 1) AS vv_type,
    (SELECT value.string_value FROM UNNEST(event_params) WHERE key = 'vv_detail' LIMIT 1) AS vv_detail
  FROM `project.analytics_PROPERTY_ID.events_*`
  WHERE _TABLE_SUFFIX BETWEEN start_suffix AND end_suffix
    AND REGEXP_CONTAINS(_TABLE_SUFFIX, r'^\d{8}$')
)
SELECT
  CASE
    WHEN vv_type = 'pending' THEN 'unclassified'
    WHEN table_suffix >= cutover_suffix THEN vv_type
    -- Pre-0.5.0 IP-verified fetchers logged agent_verified with ip_match|user_directed.
    -- OpenAI, Perplexity, Mistral and Kimi only had fetcher tokens on IP lists;
    -- Anthropic (Claude-User vs Claude-Agent) and Google (user-triggered fetchers vs Google-Agent)
    -- shared ip_match|user_directed and cannot be separated from vv_detail alone without raw UA logs.
    WHEN vv_type = 'agent_verified'
      AND SPLIT(vv_detail, '|')[SAFE_OFFSET(1)] = 'ip_match'
      AND SPLIT(vv_detail, '|')[SAFE_OFFSET(2)] = 'user_directed'
      AND SPLIT(vv_detail, '|')[SAFE_OFFSET(0)] IN ('openai', 'perplexity', 'mistral', 'kimi')
      THEN 'crawler_verified'
    -- Pre-0.5.0 unverified UA claims logged agent_unverified with claim=ua_token and no browser declared_agent.
    -- Nearly all UA tokens are crawlers/fetchers (66 of 69); only Claude-Agent, Google-Agent and Blueno
    -- stay agent_unverified (historical vv_detail does not store the raw UA token string).
    WHEN vv_type = 'agent_unverified'
      AND SPLIT(vv_detail, '|')[SAFE_OFFSET(3)] = 'ua_token'
      AND COALESCE(SPLIT(vv_detail, '|')[SAFE_OFFSET(4)], '-') != 'declared_agent'
      THEN 'crawler_unverified'
    ELSE vv_type
  END AS vv_type_normalized,
  vv_detail
FROM raw;
```
