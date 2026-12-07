# getrestore-site

The getrestore.ai website. Design edits the Restore.ai Design canvas on claude.ai; this repo compiles
the canvas's artboards into a static site and GitHub Pages serves it.

**This repo is public.** Nothing internal goes in it: no canvas notes, no comments, no credentials. The
build refuses any file in `src/` that is not an artboard or one of its assets, and any HTML or CSS
comment in an artboard.

## How a change ships

1. A designer edits the canvas (`canvas` in `site.config.json`).
2. In Claude Code they run `/publish-restoreai-website`. It copies the artboards and their assets into
   `src/`, records the canvas version in `src/canvas-version.txt` and opens a pull request.
3. CI runs the tests and the build. Engineering is asked to review (CODEOWNERS) but approval is not
   required.
4. Merging to `main` deploys. Reverting the merge rolls the site back.

## Layout

| Path | What |
|---|---|
| `src/` | The canvas: `*.dc.html` artboards and the files they use. Written by the publish skill only. |
| `static/` | Pages kept by hand, outside the canvas (none today: the `Privacy` artboard replaced `privacy-policy.html`), and the `shareImage` file. An artboard with the same route replaces one. |
| `site.config.json` | Canvas URL, stage, domains, routes, ad tag IDs, per-page meta description (also used for link previews with the page title), `shareImage` (the link-preview image, a .png or .jpg in `static/`), `redirects` (old URL to a page of the site). |
| `compiler/` | `compile.mjs` turns an artboard into a template tree; `dc-runtime.js` renders it with Preact (server side at build, hydrated in the browser); `tracking.mjs` writes the ad tags and the Marketech tracker; `build.mjs` writes `dist/`. |
| `test/` | One test per supported syntax feature, the guards, and a golden build of `test/fixtures/`. |

Routes: `home` is `/`, `routes` maps artboard names to paths, any other artboard `Name.dc.html` is
served at `/name`. Links between artboards (`href="Trial.dc.html"`) become those paths.
`redirects` keeps the Webflow site's old URLs alive (`/case-study/andie-swim` to `/case-andie`): each
becomes a `noindex` page that forwards to its target, keeping the query string, so ad and email links with
UTM tags still land (a referrer-only source shows as the old URL; tagged links keep their attribution). A
target must be a page of the site. The build also writes `404.html`: a URL with a trailing slash
(`/case-andie/`), which Webflow forwarded and Pages does not serve, retries once without it.

Syntax the compiler does not know fails the build with the file and line. Adding support means a change
in `compiler/compile.mjs` (and `dc-runtime.js` for new runtime behaviour) plus a test.

## Commands

```bash
npm ci
npm test                       # unit tests + golden build
npm run preview                # build, then serve dist/ on http://localhost:4321
UPDATE_GOLDEN=1 npm test       # accept a reviewed change to the golden pages
```

## Stages

`stage` in `site.config.json`:

- `staging`: pages carry `noindex`, `robots.txt` disallows everything. The Meta Pixel loads and runs
  `init` with automatic events off and no `track` call; Google's `gtag.js` loads with no `config` call.
  The Marketech tracker does not load. Nothing is sent. (With `config`, the Ads account's automatic events send `page_view`, `form_start`,
  `form_submit` and the form fields, whatever `send_page_view` or `ga-disable` say.)
- `production`: indexable, and the tags send what the Webflow site sent: Meta `PageView`, `ViewContent`
  on `tracking.viewContentRoute` (`/start-free-trial`), `AddToCart` on clicks of any link to that route,
  `Lead` on a lead submit; Google Ads `config`. The canvas needs no tracking
  classes: Webflow's `.mkt-link-clicked` and `.mkt-form-submitted` are replaced by these rules.
  The Marketech tracker (`tracking.marketechWriteKey`, our tracking hub) loads too: `Viewed Page` once it
  loads, `Link Clicked` (`href`, `text`) on a link to that route, and `Form Submitted` with every named field
  of the form on a lead submit, empty ones as `''` as on Webflow (the canvas inputs `company` and `website`
  arrive as Webflow's `company_name` and `website_url`). It keeps Webflow's `destinations: { google: {} }`,
  which carries gclid and the GA client id to the hub. The
  email identifies the visitor in the hub, whose Klaviyo destination notifies the team of the lead.
  A lead submit is a form whose email passes the rule the Trial and Demo logic enforces (stricter than the
  browser's `type=email`, which accepts `a@b`), counted once per email per page load, whatever its case;
  a resubmit of the same email that adds fields is not sent again. A test fails if the canvas forms stop
  using that rule (`LEAD_EMAIL` in `compiler/tracking.mjs`).

## Launch runbook (staging to getrestore.ai)

Domain registrar and DNS: Namecheap. Before launch Webflow holds `@` (A `198.202.211.1`) and `www`
(CNAME `cdn.webflow.com`).

Staging, once:
1. Namecheap: add CNAME `new` -> `marketech-labs.github.io.`
2. Repo Settings > Pages: custom domain `new.getrestore.ai`, then Enforce HTTPS once the certificate
   is issued.
3. On `new.getrestore.ai`, with the browser's network panel open, load each page and submit a form:
   no request to `facebook.com/tr`, `googleadservices.com`, `google.com/pagead`, `google.com/ccm`
   `google.com/rmkt`, `d2xo6khwzbhes8.cloudfront.net` (the Marketech tracker) or
   `vpsy1npuua.execute-api.us-east-1.amazonaws.com` (the tracking hub).

Launch:
1. Org Settings > Pages > verified domains: verify `getrestore.ai` (a TXT record), so no other GitHub
   account can serve it.
2. PR: `stage` -> `production`. Merge only once the Marketech tracker and the team's lead notification
   work, then run steps 3 and 4 straight away: from the merge until the domain moves, `new.getrestore.ai`
   serves the production build, indexable and sending live ad events.
3. Repo Settings > Pages: custom domain `getrestore.ai`.
4. Namecheap: `@` -> four A records `185.199.108.153`, `185.199.109.153`, `185.199.110.153`,
   `185.199.111.153`; `www` -> CNAME `marketech-labs.github.io.`; remove the `new` record.
5. Enforce HTTPS once the certificate is issued. Check with Meta Pixel Helper and Google Tag Assistant
   on getrestore.ai: `PageView` and the Ads tag on every page, `ViewContent` on `/start-free-trial`,
   `AddToCart` on a tracked CTA click and `Lead` on a lead submit. In the network panel, submit the
   trial form with an internal address: a request to the tracking hub carries `Form Submitted` with that
   email, and the team's lead notification arrives. Open each `redirects` URL in `site.config.json` with
   `?utm_source=test`: it lands on its target with the query kept.
6. Keep Webflow active for two weeks. Rollback: put back the two Webflow records above.
