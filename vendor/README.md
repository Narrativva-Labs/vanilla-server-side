# Vendored Visitor Verdict server 0.9.2

Source: visitor-verdict/server on branch main (commit 85c7352, 16 Dec 2026).
Accepts a Poppy Session JWT whose `iat` precedes its delegation's `iat` by up to
60 seconds (a real Meta Muse join was rejected with `poppy_time`). Built with npm
pack; the archive is unpatched. Older archives remain for upgrade tests and rollback.

SHA-512:

```text
96ba5d01362459fe6a929c0f0729c50af7a5f7e7404827bf5b8539fadbde6c9617a35164d30a27e4c48b4f2bd8a183201eab4b976bc5ccc3f406fea8d094445e
sha512-lrpdATYkWf5qkpwPBynFCvel9+dASCe/W4U5+tvebJYXo1Fk0won5MSLTyvYoYMgHqtLl2vFzMP0Bv6o0JREXg==
```

Dependencies and npm integrity are pinned in package-lock.json.

## Previous: 0.9.1

SHA-512:

```text
2492ad55d36f667542580c94f69389ae456db0d41ceed81dc4a1db28ea3452eece9a40db2981c897b8729a977e366673cdb27c2eb8cac93a58b9e97c52b42c12
sha512-9k0h0ISO3y32nKq6AKLYAG/50FKnmcnr08jd3PiBIRrcCCE105qrOLBSlrFr8UscfDhhKMGhzP4dYYSEcTYypg==
```

## Previous: 0.9.0

Source: visitor-verdict/server on branch main, tag server-v0.9.0 (commit 9ee27b6, 6 Dec 2026). Built with npm pack; the archive is unpatched. Older archives stay for upgrade tests and rollback.

SHA-512:

```text
2e565d21ad8b188cfda8a3768dc05b2546110fab7502a6fdea100cf50d4126d68a3575c312120d9815a62ef77945458aaea248ef090c44b5101831e09a87eb0e
sha512-LlZdIa2LGIz9qKN2jcBbJUYRD6t1Aqb96hAM9Q1BJtaKNXXDEhINmBWmLvd5RUWKrqJI7wkMRLUQGDHgmofrDg==
```

Build: npm run build; npm pack from server/. Dependencies remain pinned in package-lock.json.
