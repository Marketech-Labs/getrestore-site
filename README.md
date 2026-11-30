# getrestore-site

The getrestore.ai website. Design edits the Restore.ai Design canvas on claude.ai; this repo compiles
the canvas's artboards into a static site and GitHub Pages serves it.

**This repo is public.** Nothing internal goes in it: no canvas notes, no comments, no credentials. The
build refuses any file in `src/` that is not an artboard or one of its assets.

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
| `static/` | Pages kept by hand, outside the canvas (`privacy-policy.html`). An artboard with the same route replaces one. |
| `site.config.json` | Canvas URL, stage, domains, routes, ad tag IDs, per-page meta description. |
| `compiler/` | `compile.mjs` turns an artboard into a template tree; `dc-runtime.js` renders it with Preact (server side at build, hydrated in the browser); `tracking.mjs` writes the ad tags; `build.mjs` writes `dist/`. |
| `test/` | One test per supported syntax feature, the guards, and a golden build of `test/fixtures/`. |

Routes: `home` is `/`, `routes` maps artboard names to paths, any other artboard `Name.dc.html` is
served at `/name`. Links between artboards (`href="Trial.dc.html"`) become those paths.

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

- `staging`: pages carry `noindex`, `robots.txt` disallows everything, the Meta Pixel and Google Ads tags
  load but send no events.
- `production`: indexable, and the tags send what the Webflow site sent: Meta `PageView`, `ViewContent`
  on `/start-free-trial`, `AddToCart` on clicks of `.mkt-link-clicked`, `Lead` on submits of
  `.mkt-form-submitted`; Google Ads `config`.

## Launch runbook (staging to getrestore.ai)

Domain registrar and DNS: Namecheap. Before launch Webflow holds `@` (A `198.202.211.1`) and `www`
(CNAME `cdn.webflow.com`).

Staging, once:
1. Namecheap: add CNAME `new` -> `marketech-labs.github.io.`
2. Repo Settings > Pages: custom domain `new.getrestore.ai`, then Enforce HTTPS once the certificate
   is issued.

Launch:
1. Org Settings > Pages > verified domains: verify `getrestore.ai` (a TXT record), so no other GitHub
   account can serve it.
2. PR: `stage` -> `production`. Merge.
3. Repo Settings > Pages: custom domain `getrestore.ai`.
4. Namecheap: `@` -> four A records `185.199.108.153`, `185.199.109.153`, `185.199.110.153`,
   `185.199.111.153`; `www` -> CNAME `marketech-labs.github.io.`; remove the `new` record.
5. Enforce HTTPS once the certificate is issued. Check with Meta Pixel Helper and Google Tag Assistant
   that `PageView` and the Ads tag fire on getrestore.ai.
6. Keep Webflow active for two weeks. Rollback: put back the two Webflow records above.
