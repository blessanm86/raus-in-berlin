# Production domain — BLE-174

Canonical origin: **https://rausinberlin.de** (apex). The owner purchased this
Porkbun domain on 9 November 2026. It remains registered and renewed by the owner
through the existing Porkbun account; there is no transfer, new purchase or plan
upgrade. The registrar UI showed expiry **9 November 2027** on 11 November 2026.
The owner is responsible for checking auto-renew, payment validity and renewal
notices before that date. This work does not change renewal/billing settings.

## Hosting and DNS

Use the existing Vercel `raus-in-berlin` project in
`blessan-babu-mathews-projects` (Hobby), linked to
`blessanm86/raus-in-berlin`, production branch `main`. BLE-169 / PR #80 established
that hosting path; see [web hosting](web-hosting.md) for build and code rollback.

The domain is attached to that project's production environment. Vercel's domain
configuration permanently redirects `www.rausinberlin.de` to `rausinberlin.de`
with **308**. HTTPS is managed by Vercel; do not upload private keys or disable
certificate validation during verification.

Keep the current Porkbun authoritative nameservers. On 11 November 2026 Vercel
recommended these project-specific records, saved in Porkbun at TTL **600**:

| Type | Host in Porkbun | Value |
| --- | --- | --- |
| A | blank (apex) | `216.198.79.1` |
| A | blank (apex) | `64.29.17.1` |
| CNAME | `www` | `5f114469c8e18a57.vercel-dns-017.com` |

Reread current Vercel recommendations before future changes; do not assume these
addresses apply to another project. Nameservers remain `curitiba`, `fortaleza`,
`maceio` and `salvador` under `ns.porkbun.com`. The pre-existing wildcard
`CNAME * → pixie.porkbun.com` at TTL 600 remains unchanged. The explicit `www`
record overrides it. No email records or unrelated DNS services were changed.

Before this change there were exactly two records: apex
`ALIAS → pixie.porkbun.com` and wildcard `CNAME * → pixie.porkbun.com`, both TTL
600. Public apex answers were `207.207.210.107` and `207.207.210.229`. The root
ALIAS was edited to the first A record; the second A and explicit www CNAME were
added. No bulk deletion or nameserver replacement was performed.

## Canonical URLs and indexing

Astro `site` already uses `https://rausinberlin.de`. The published homepage now
sets both its canonical link and `og:url` from that configured origin, including
in PR previews and on the fallback Vercel hostname. Archived local experiment
pages are not given production canonical URLs and remain outside the deployed
artifact. BLE-175/176 should use this origin for future sitemap/feed/social URLs.

BLE-175 supersedes the original blanket noindex policy. Explicit production builds
index the real homepage at the apex; previews/local builds, archived experiments,
404s and alternate hosting names retain HTML and/or HTTP noindex as appropriate.
The sitemap contains only the canonical homepage. Filter/query URLs share its
static HTML and canonical URL. See [SEO policy](web-seo.md) for release checks and
rollback; no DNS/domain changes are required. The unowned old brand domain has no
assumed redirect.

## Verification and operations

After a record change, check both authoritative DNS and public resolver results.
Cached answers may survive the prior TTL; success in one resolver is not proof of
instant global propagation. Use Vercel's Domains view or:

```sh
vercel domains verify rausinberlin.de --scope blessan-babu-mathews-projects --json
vercel domains verify www.rausinberlin.de --scope blessan-babu-mathews-projects --json
curl -I https://rausinberlin.de/
curl -I 'https://www.rausinberlin.de/example?probe=1'
curl -I http://rausinberlin.de/
```

Confirm Vercel's DNS configuration is valid (ownership `verified: true` alone is
insufficient), real HTTPS succeeds for both hostnames, apex serves the intended
real-data build, HTTP upgrades to HTTPS, and the www redirect preserves path/query.
After deployment check rendered canonical/og:url and the environment-appropriate indexing policy. Check static assets
and excluded experiment/Storybook routes too. Never bypass TLS warnings to claim
success. Current acceptance evidence belongs in the ticket/PR handoff and the
main checkout's ignored `.local/web-domain/ble-174/` directory.

For a code failure, keep DNS attached and roll back the Vercel deployment as in
BLE-169. For a domain-routing failure, the existing
`https://raus-in-berlin.vercel.app` production alias remains a diagnostic/fallback
URL. If reverting the registrar change is necessary, restore the apex ALIAS to
`pixie.porkbun.com` (remove only the two replacement apex A records), remove only
the explicit www CNAME added here, and retain the original wildcard. This restores
parking, not the app. Save current records first; never delete unrelated DNS.
Allow TTL expiry and recheck both DNS and HTTPS after a rollback. Remove Vercel's
custom-domain attachments only if deliberately relinquishing this routing; do not
change registrar ownership, nameservers or email as an incidental recovery step.
