# Reel Studio sales site

Static pages, one stylesheet, no build step, no external scripts. Every link is relative, so the site works at a
domain root or under a subpath.

| File | What |
|---|---|
| `index.html` | Product page: hero, screenshots, how it works, what you get, pricing, what you need, FAQ |
| `thanks.html` | Where both Stripe Payment Links redirect. Reads `?plan=once|monthly&session_id={CHECKOUT_SESSION_ID}` and asks the download server for the buyer's links |
| `update.html` | What the app's "Update available" card opens: the newest version for a browser that remembers its download code, else the "email me my link" form |
| `downloads.js` | Shared by the two pages: talks to `https://dl.getreelstudio.com` (see `worker/`) |
| `terms.html`, `privacy.html`, `refund.html` | Terms of sale, privacy policy, refund policy |
| `style.css` | All styling. Dark theme; the hero's raw-take timeline is pure CSS and stops under `prefers-reduced-motion` |
| `fonts/` | Geist and Geist Mono (variable woff2), served from this site so no page calls a font CDN. SIL OFL 1.1, see `fonts/OFL.txt` |
| `favicon.svg` | The site icon |
| `img/` | One real reel and the app photographed on it (see `img/CREDITS.md`); `hero-reel.mp4` is the muted loop in the hero phone. The landing page crops them in CSS (`.crop` with `--x/--y/--w/--h` in pixels of the 1280x820 original) |
| `wrangler.jsonc`, `site-worker.js`, `.assetsignore` | How Cloudflare serves this site (see below) |
| `outshoot/` | The Outshoot phone-app site for `outshoot.studio`: home, support, terms, privacy, its own stylesheet and Worker. Not part of this site's assets (see `.assetsignore`). See "Outshoot site" below |
| `worker/` | The Cloudflare Worker behind `dl.getreelstudio.com`: paid downloads, the update manifest, the release tool. Its own README |

## License

`worker/` and `posting/` are licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`).
Each has a `LICENSE` file, and Copyright (C) 2026 Curate Technologies LLC. This grants no rights in the Reel Studio name
or logo. The rest of this repository (the pages, their wording, images and design) is not offered under an open-source
license; `fonts/` keeps its own license.

## Publish on Cloudflare

The site is an assets-only Cloudflare Worker named `reel-studio-site` (config: `wrangler.jsonc`), on custom domains
`getreelstudio.com` and `www.getreelstudio.com`. `site-worker.js` redirects www to the bare domain and adds the
security headers; `.assetsignore` keeps `worker/`, the config and this README off the site.

Merging to `main` does not publish. After a merge, from this folder:

```
npx wrangler deploy
```

(`worker/node_modules/.bin/wrangler deploy` works too once `npm ci` has run in `worker/`.) Pages are served without
the `.html`: `/thanks.html?…` redirects to `/thanks?…` with the query kept, so the Stripe redirect URLs and the
app's `update.html` link keep working.

Preview locally with `npx wrangler dev` (or `python -m http.server 8000`) in this folder.

## Stripe

Set each Payment Link's "after payment" redirect to the thanks page on the published site:

- $99 link: `<site>/thanks.html?plan=once&session_id={CHECKOUT_SESSION_ID}`
- $20/month link: `<site>/thanks.html?plan=monthly&session_id={CHECKOUT_SESSION_ID}`

`{CHECKOUT_SESSION_ID}` is typed literally: Stripe replaces it. The thanks page uses it to fetch the buyer's
download links from the Worker.

Use `<site>/terms.html` and `<site>/privacy.html` for the Stripe ToS and privacy URLs.

## Outshoot site

`outshoot/` is a separate assets-only Worker named `outshoot-site` (`outshoot/wrangler.jsonc`) for the phone app's
home page, `/support`, `/terms`, `/privacy` and `/licenses`. No JavaScript, one stylesheet, system fonts. Each page is one HTML file,
and the copy is in that file. `terms.html` and `privacy.html` hold the phone-app legal text. The plan names, prices and limits appear on the home, support and
terms pages, and a test fails if they differ.

`licenses.html` is the open-source list that Terms section 4 points to: every open-source component inside the iPhone app,
its license and copyright line, and each license text once. It is generated from the app's code for each app version, not
written by hand; regenerate it when an app version changes its dependencies, and update the version and date at its top.

Merging does not publish. Once `outshoot.studio` is a zone on the Cloudflare account, from `outshoot/`:

```
npx wrangler deploy
```

Preview locally with `npx wrangler dev --local-protocol https` in `outshoot/` (the custom-domain route makes plain
http redirect to https), then `curl -k` or open `https://127.0.0.1:8787`.

Checks, from the repository root, no install needed: `node --test outshoot/test/pages.test.mjs`. They check every link and anchor,
the plan figures, that no page needs JavaScript or has an em dash, and the redirects in both site Workers.

`getreelstudio.com/support` redirects to `https://outshoot.studio/support` (`site-worker.js`).

## Placeholders to replace

Replace every occurrence across all `.html` files (for example `sed -i 's|#STRIPE_LINK_ONCE|https://buy.stripe.com/...|g' *.html`).

| Placeholder | Replace with | Where |
|---|---|---|
| `#STRIPE_LINK_ONCE` | The $99 one-time Payment Link URL | `index.html` |
| `#STRIPE_LINK_MONTHLY` | The $20/month Payment Link URL | `index.html` |
| `#STRIPE_PORTAL` | The Stripe Customer Portal login link | `thanks.html`, `refund.html` |
| `[LEGAL ENTITY NAME]` | The seller's legal name | every page |
| `[MAILING ADDRESS]` | The seller's support mailing address | `terms.html`, `privacy.html`, `refund.html` |
| `[SUPPORT EMAIL]` | The support email address (also used inside `mailto:` links) | every page |

The product name appears as the literal `Reel Studio` everywhere, so a rename is a single replace.

Check nothing is left: `grep -n "STRIPE_\|\[LEGAL ENTITY NAME\]\|\[MAILING ADDRESS\]\|\[SUPPORT EMAIL\]" *.html`

## Keep in sync with the app

The privacy policy's network list describes app version 0.1.2. Re-check it against the app whenever a release adds
or removes a network call.
