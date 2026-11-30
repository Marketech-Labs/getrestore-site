// Builds dist/ from src/ (the canvas files), static/ (hand-kept pages) and
// site.config.json. Fails with every problem listed when anything is off.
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

const walk = (dir, base = dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const p = path.join(dir, d.name);
        return d.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
      })
    : [];

const json = (x) => JSON.stringify(x).replace(/</g, '\\u003c');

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
  const staticFiles = walk(path.join(root, staticDir)).filter((f) => /^[^/]+\.html$/.test(f));
  const staticRoutes = new Set(staticFiles.map((f) => '/' + f.replace(/\.html$/, '')));
  for (const [n, r] of Object.entries(routes)) {
    if (!/^\/[a-z0-9-]*$/.test(r)) errors.push(`site.config.json: route "${r}" for ${n} must look like /name.`);
    if (staticRoutes.has(r)) errors.push(`route ${r} is both the artboard ${n} and static/${r.slice(1)}.html; delete the static file once the artboard replaces it.`);
  }
  if (cfg.home && !pages.has(cfg.home)) errors.push(`site.config.json: home "${cfg.home}" has no ${cfg.home}.dc.html.`);

  const compiled = {};
  for (const f of dcFiles) {
    const source = fs.readFileSync(path.join(srcDir, f), 'utf8');
    if (source.includes('<!--')) errors.push(`src/${f}: contains an HTML comment. Comments stay in the canvas (the repo is public).`);
    const c = compileDC(source, { file: `src/${f}`, pages, assets, routes, staticRoutes });
    errors.push(...c.errors);
    compiled[c.name] = c;
  }
  if (errors.length) return { pages: [], errors };

  // Server render every page with the same runtime the browser hydrates with.
  const dc = createDC(P);
  const factories = {};
  for (const c of Object.values(compiled)) {
    factories[c.name] = `function(DCLogic){\n${c.code}\n;return Component;}`;
    try {
      dc.define(c.name, new Function('DCLogic', `${c.code}\n;return Component;`), c.tree, c.defaults);
    } catch (e) {
      errors.push(`src/${c.name}.dc.html: the logic script does not run (${e.message}).`);
    }
  }
  if (errors.length) return { pages: [], errors };

  const stage = cfg.stage === 'production' ? 'production' : 'staging';
  const live = stage === 'production';
  const domain = cfg.domains[stage];
  const versionPath = path.join(srcDir, VERSION_FILE);
  const version = fs.existsSync(versionPath) ? fs.readFileSync(versionPath, 'utf8').trim() : '';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const extraHead = (route, desc) =>
    [
      `<link rel="canonical" href="https://${domain}${route}">`,
      desc ? `<meta name="description" content="${esc(desc)}">` : '',
      live ? '' : '<meta name="robots" content="noindex,nofollow">',
      version ? `<meta name="canvas-version" content="${esc(version)}">` : '',
      trackingHead(cfg.tracking || {}, live),
    ].filter(Boolean);

  const outDir = path.join(root, out);
  const built = [];
  const html = {};
  for (const c of Object.values(compiled)) {
    let body;
    try {
      body = renderToString(P.h(dc.get(c.name), null));
    } catch (e) {
      errors.push(`src/${c.name}.dc.html: the page fails to render (${e.message}). renderVals() must not need the browser (window, document).`);
      continue;
    }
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
${[...c.head, ...extraHead(route, cfg.pages?.[c.name]?.description), ...c.helmet].join('\n')}
</head>
<body>
<div id="dc-root" style="display:contents">${body}</div>
<script type="module">
import * as P from '/assets/preact.module.js';
import { createDC } from '/assets/dc-runtime.js';
const dc = createDC(P);
${defs}
P.hydrate(P.h(dc.get(${json(c.name)}), null), document.getElementById('dc-root'));
</script>
</body>
</html>
`;
    built.push({ name: c.name, route, file: fileForRoute(route) });
  }
  if (errors.length) return { pages: [], errors };

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });
  for (const [f, content] of Object.entries(html)) fs.writeFileSync(path.join(outDir, f), content);
  for (const f of assets) {
    fs.mkdirSync(path.dirname(path.join(outDir, f)), { recursive: true });
    fs.copyFileSync(path.join(srcDir, f), path.join(outDir, f));
  }
  for (const f of staticFiles) {
    const route = '/' + f.replace(/\.html$/, '');
    const page = fs.readFileSync(path.join(root, staticDir, f), 'utf8');
    if (!page.includes('</head>')) {
      errors.push(`static/${f}: no </head>.`);
      continue;
    }
    fs.writeFileSync(path.join(outDir, f), page.replace('</head>', `${extraHead(route, cfg.pages?.[f.replace(/\.html$/, '')]?.description).join('\n')}\n</head>`));
  }
  const preactDist = path.dirname(createRequire(import.meta.url).resolve('preact'));
  fs.copyFileSync(path.join(preactDist, 'preact.module.js'), path.join(outDir, 'assets/preact.module.js'));
  fs.copyFileSync(path.join(here, 'dc-runtime.js'), path.join(outDir, 'assets/dc-runtime.js'));
  fs.writeFileSync(path.join(outDir, 'robots.txt'), live ? 'User-agent: *\nAllow: /\n' : 'User-agent: *\nDisallow: /\n');
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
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
