// Builds dist/ from src/ (the canvas files), static/ (hand-kept pages) and
// site.config.json. Fails with every problem listed when anything is off.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from 'preact';
import { render as renderToString } from 'preact-render-to-string';
import { compileDC, fileForRoute, pageName, routeFor } from './compile.mjs';
import { createDC } from './dc-runtime.js';
import { trackingHead } from './tracking.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ASSET_EXT = /\.(css|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf)$/i;
const VERSION_FILE = 'canvas-version.txt';
const EXTERNAL = /^(https?:|mailto:|tel:|data:|\/\/)/;

// Dotfiles (.DS_Store and the like) are never part of the site.
const walk = (dir, base = dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        if (d.name.startsWith('.')) return [];
        const p = path.join(dir, d.name);
        return d.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
      })
    : [];

const json = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => unescape(m[1])));

/** Builds the site. Returns {pages: [{name, route, file}], errors: []}; writes nothing when errors is non-empty. */
export function build({ root, src = 'src', staticDir = 'static', out = 'dist', config: cfgIn }) {
  const cfg = cfgIn || JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
  const srcDir = path.join(root, src);
  const errors = [];
  const files = walk(srcDir);

  // Only canvas artboards and their assets may live in src/ (the repo is public).
  const dcFiles = files.filter((f) => /^[^/]+\.dc\.html$/.test(f));
  const assets = new Set(files.filter((f) => ASSET_EXT.test(f)));
  for (const f of files) {
    if (f.endsWith('canvas.json')) errors.push(`src/${f}: canvas.json holds the canvas notes and stickies; it never goes in the repo.`);
    else if (!dcFiles.includes(f) && !assets.has(f) && f !== VERSION_FILE) errors.push(`src/${f}: this kind of file is not allowed in src/.`);
  }
  if (!dcFiles.length) errors.push('src/: no .dc.html artboards.');

  const pages = new Set(dcFiles.map(pageName));
  const routes = Object.fromEntries([...pages].map((n) => [n, routeFor(n, cfg)]));
  const staticAll = walk(path.join(root, staticDir));
  const staticFiles = staticAll.filter((f) => /^[^/]+\.html$/.test(f));
  // The link-preview image (og:image) is the one non-page file static/ may hold.
  const shareImage = cfg.shareImage;
  if (shareImage) {
    // Link-preview crawlers drop an image that is not a real PNG/JPEG or is over 5 MB.
    const file = path.join(root, staticDir, shareImage);
    const bytes = /^[a-z0-9._-]+\.(png|jpe?g)$/.test(shareImage) && staticAll.includes(shareImage) ? fs.readFileSync(file) : null;
    const isImage = bytes && (bytes.subarray(0, 4).toString('hex') === '89504e47' || bytes.subarray(0, 3).toString('hex') === 'ffd8ff');
    if (!isImage || bytes.length > 5e6) errors.push(`site.config.json: shareImage "${shareImage}" must be a PNG or JPEG of at most 5 MB in static/, named with lowercase letters, digits, dots and dashes.`);
  }
  for (const f of staticAll) if (!staticFiles.includes(f) && f !== shareImage) errors.push(`static/${f}: only top-level .html pages are allowed in static/.`);
  const staticRoutes = new Set(staticFiles.map((f) => '/' + f.replace(/\.html$/, '')));
  const owner = {};
  for (const [n, r] of Object.entries(routes)) {
    if (!/^\/[a-z0-9-]*$/.test(r)) errors.push(`site.config.json: route "${r}" for ${n} must look like /name.`);
    if (staticRoutes.has(r)) errors.push(`route ${r} is both the artboard ${n} and static/${r.slice(1)}.html; delete the static file once the artboard replaces it.`);
    if (owner[r]) errors.push(`route ${r} is claimed by both ${owner[r]}.dc.html and ${n}.dc.html.`);
    owner[r] = n;
  }
  for (const k of Object.keys(cfg.pages || {})) {
    if (!pages.has(k) && !staticFiles.includes(k + '.html')) errors.push(`site.config.json: pages "${k}" matches no artboard or static page.`);
  }
  if (cfg.home && !pages.has(cfg.home)) errors.push(`site.config.json: home "${cfg.home}" has no ${cfg.home}.dc.html.`);
  const tracking = cfg.tracking || {};
  if (!tracking.marketechWriteKey !== !tracking.marketechHubUrl) errors.push('site.config.json: tracking.marketechWriteKey and tracking.marketechHubUrl go together.');
  if (tracking.viewContentRoute && !owner[tracking.viewContentRoute] && !staticRoutes.has(tracking.viewContentRoute)) {
    errors.push(`site.config.json: tracking.viewContentRoute "${tracking.viewContentRoute}" is not a page of the site.`);
  }
  // Old URLs (the Webflow site's) kept alive: each becomes a page that forwards to a page of
  // this site, keeping the query string, so ad and email links with UTM tags still land.
  const redirects = cfg.redirects || {};
  for (const [from, to] of Object.entries(redirects)) {
    if (!/^(\/[a-z0-9-]+)+$/.test(from)) errors.push(`site.config.json: redirect "${from}" must look like /name or /dir/name.`);
    else if (owner[from] || staticRoutes.has(from)) errors.push(`site.config.json: redirect "${from}" is a page of the site; drop the redirect or the page.`);
    else if (['/index', '/404'].includes(from)) errors.push(`site.config.json: redirect "${from}" would overwrite ${from.slice(1)}.html.`);
    else {
      // A redirect under a page (/start-free-trial/old) makes a folder that can shadow the page on Pages.
      const parts = from.split('/').slice(1, -1);
      parts.forEach((_, i) => {
        const parent = '/' + parts.slice(0, i + 1).join('/');
        if (owner[parent] || staticRoutes.has(parent)) errors.push(`site.config.json: redirect "${from}" sits under the page ${parent}.`);
      });
    }
    if (!owner[to] && !staticRoutes.has(to)) errors.push(`site.config.json: redirect "${from}" goes to "${to}", which is not a page of the site.`);
  }

  const staticPages = {};
  for (const f of staticFiles) {
    const page = fs.readFileSync(path.join(root, staticDir, f), 'utf8');
    if (!page.includes('</head>')) errors.push(`static/${f}: no </head>.`);
    staticPages[f] = page;
  }

  const compiled = {};
  for (const f of dcFiles) {
    const source = fs.readFileSync(path.join(srcDir, f), 'utf8');
    if (source.includes('<!--')) errors.push(`src/${f}: contains an HTML comment. Comments stay in the canvas (the repo is public).`);
    const c = compileDC(source, { file: `src/${f}`, pages, assets, routes, staticRoutes });
    errors.push(...c.errors);
    compiled[c.name] = c;
  }
  if (errors.length) return { pages: [], errors };

  // Server render every page with the same runtime the browser hydrates with,
  // in strict mode as the browser's module script runs it.
  const dc = createDC(P);
  const factories = {};
  for (const c of Object.values(compiled)) {
    const body = `'use strict';\n${c.code}\n;return Component;`;
    factories[c.name] = `function(DCLogic){${body}}`;
    try {
      dc.define(c.name, new Function('DCLogic', body), c.tree, c.defaults);
    } catch (e) {
      errors.push(`src/${c.name}.dc.html: the logic script does not run (${e.message}).`);
    }
  }
  if (errors.length) return { pages: [], errors };

  const bodies = {};
  for (const c of Object.values(compiled)) {
    try {
      bodies[c.name] = renderToString(P.h(dc.get(c.name), null));
    } catch (e) {
      errors.push(`src/${c.name}.dc.html: the page fails to render (${e.message}). renderVals() must not need the browser (window, document).`);
    }
  }
  if (errors.length) return { pages: [], errors };

  // Check what the pages actually render, which covers values from renderVals():
  // every local file exists, every link lands on a page, every #anchor on an id.
  const pageIds = Object.fromEntries(Object.entries(bodies).map(([n, b]) => [routes[n], ids(b)]));
  for (const [n, b] of Object.entries(bodies)) {
    const at = `src/${n}.dc.html`;
    const refs = [
      ...[...b.matchAll(/\s(href|src|poster)="([^"]*)"/g)].map((m) => [m[1], unescape(m[2])]),
      ...[...b.matchAll(/\ssrcset="([^"]*)"/g)].flatMap((m) => unescape(m[1]).split(',').map((s) => ['src', s.trim().split(/\s+/)[0]])),
      ...[...unescape(b).matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => ['src', m[1].trim()]),
    ];
    for (const [kind, ref] of refs) {
      if (!ref || EXTERNAL.test(ref)) continue;
      let [p, frag] = ref.replace(/^\.\//, '').split('#');
      if (frag === 'top') frag = ''; // the HTML spec scrolls #top to the top, no id needed
      if (p.endsWith('.dc.html')) {
        errors.push(`${at}: link "${ref}" comes from renderVals(); artboard links must be written in the markup so they become page links.`);
        continue;
      }
      if (!p) {
        if (frag && !pageIds[routes[n]].has(frag)) errors.push(`${at}: link "#${frag}" has no element with id="${frag}" on the page.`);
        continue;
      }
      const route = p.replace(/\?.*$/, '');
      if (route.startsWith('/') && (owner[route] || staticRoutes.has(route))) {
        if (frag && owner[route] && !pageIds[route].has(frag)) errors.push(`${at}: link "${ref}" has no element with id="${frag}" on ${route}.`);
        continue;
      }
      if (!assets.has(route.replace(/^\//, ''))) errors.push(`${at}: ${kind === 'href' ? 'link' : 'file'} "${ref}" is not a page or a file in the canvas.`);
    }
  }
  if (errors.length) return { pages: [], errors };

  const stage = cfg.stage === 'production' ? 'production' : 'staging';
  const live = stage === 'production';
  const domain = cfg.domains[stage];
  const versionPath = path.join(srcDir, VERSION_FILE);
  const version = fs.existsSync(versionPath) ? fs.readFileSync(versionPath, 'utf8').trim() : '';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  // Link previews (LinkedIn, Slack, X) read og:* and twitter:*; they reuse the page's title and
  // description, plus the site-wide shareImage when one is set.
  const extraHead = (route, desc, title) =>
    [
      `<link rel="canonical" href="https://${domain}${route}">`,
      desc ? `<meta name="description" content="${esc(desc)}">` : '',
      '<meta property="og:type" content="website">',
      `<meta property="og:url" content="https://${domain}${route}">`,
      title ? `<meta property="og:title" content="${esc(title)}">` : '',
      desc ? `<meta property="og:description" content="${esc(desc)}">` : '',
      shareImage ? `<meta property="og:image" content="https://${domain}/${esc(shareImage)}">` : '',
      `<meta name="twitter:card" content="${shareImage ? 'summary_large_image' : 'summary'}">`,
      live ? '' : '<meta name="robots" content="noindex,nofollow">',
      version ? `<meta name="canvas-version" content="${esc(version)}">` : '',
      trackingHead(tracking, live),
    ].filter(Boolean);

  // The runtime URLs change with their content, so a cached old runtime never
  // meets a page built for a new one.
  const preactFile = path.join(path.dirname(createRequire(import.meta.url).resolve('preact')), 'preact.module.js');
  const runtimeFile = path.join(here, 'dc-runtime.js');
  const v = crypto.createHash('sha256').update(fs.readFileSync(preactFile)).update(fs.readFileSync(runtimeFile)).digest('hex').slice(0, 10);

  const built = [];
  const html = {};
  for (const c of Object.values(compiled)) {
    // A page ships its own logic plus every artboard it imports, transitively.
    const need = [];
    const visit = (n) => {
      if (need.includes(n)) return;
      need.push(n);
      compiled[n].imports.forEach(visit);
    };
    visit(c.name);
    const defs = need
      .map((n) => `dc.define(${json(n)}, ${factories[n]}, ${json(compiled[n].tree)}, ${json(compiled[n].defaults)});`)
      .join('\n');
    const route = routes[c.name];
    html[fileForRoute(route)] = `<!doctype html>
<html lang="${esc(c.lang)}">
<head>
${[...c.head, ...extraHead(route, cfg.pages?.[c.name]?.description, c.title), ...c.helmet].join('\n')}
</head>
<body>
<div id="dc-root" style="display:contents">${bodies[c.name]}</div>
<script type="module">
import * as P from '/assets/preact.module.js?v=${v}';
import { createDC } from '/assets/dc-runtime.js?v=${v}';
const dc = createDC(P);
${defs}
P.hydrate(P.h(dc.get(${json(c.name)}), null), document.getElementById('dc-root'));
</script>
</body>
</html>
`;
    built.push({ name: c.name, route, file: fileForRoute(route) });
  }

  const outDir = path.join(root, out);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });
  for (const [f, content] of Object.entries(html)) fs.writeFileSync(path.join(outDir, f), content);
  for (const f of assets) {
    fs.mkdirSync(path.dirname(path.join(outDir, f)), { recursive: true });
    fs.copyFileSync(path.join(srcDir, f), path.join(outDir, f));
  }
  for (const [f, page] of Object.entries(staticPages)) {
    const head = extraHead('/' + f.replace(/\.html$/, ''), cfg.pages?.[f.replace(/\.html$/, '')]?.description, unescape((page.match(/<title>([^<]*)<\/title>/) || [])[1] || '')).join('\n');
    fs.writeFileSync(path.join(outDir, f), page.replace('</head>', () => `${head}\n</head>`));
  }
  if (shareImage) fs.copyFileSync(path.join(root, staticDir, shareImage), path.join(outDir, shareImage));
  fs.copyFileSync(preactFile, path.join(outDir, 'assets/preact.module.js'));
  fs.copyFileSync(runtimeFile, path.join(outDir, 'assets/dc-runtime.js'));
  fs.writeFileSync(path.join(outDir, 'robots.txt'), live ? 'User-agent: *\nAllow: /\n' : 'User-agent: *\nDisallow: /\n');
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  // Pages serves 404.html for any unknown path. Webflow answered /name/ with a 301 to /name, so
  // links with a trailing slash still land: strip it, keep the query, and try again once.
  fs.writeFileSync(path.join(outDir, '404.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Page not found</title><meta name="robots" content="noindex">
<script>var p=location.pathname;if(p.length>1&&p.slice(-1)==='/')location.replace(p.replace(/\\/+$/,'')+location.search+location.hash)</script>
</head><body><p>Page not found. <a href="/">Go to the home page</a>.</p></body></html>
`);
  for (const [from, to] of Object.entries(redirects)) {
    const f = path.join(outDir, fileForRoute(from));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Redirecting</title>
<link rel="canonical" href="https://${domain}${esc(to)}"><meta name="robots" content="noindex">
<script>location.replace(${json(to)}+location.search+location.hash)</script>
<noscript><meta http-equiv="refresh" content="0; url=${esc(to)}"></noscript>
</head><body><a href="${esc(to)}">${esc(to)}</a></body></html>
`);
  }
  return { pages: built, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { pages, errors: all } = build({ root: path.resolve(here, '..') });
  const errors = [...new Set(all)];
  if (errors.length) {
    console.error(`Build failed, ${errors.length} problem(s):\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  for (const p of pages) console.log(`${p.route.padEnd(20)} <- ${p.name}.dc.html`);
}
