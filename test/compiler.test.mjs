// One test per .dc.html feature the compiler supports (see the Design type's
// format.md), plus the guards and a golden build of the canvas as approved.
// UPDATE_GOLDEN=1 npm test rewrites test/golden/ after a reviewed change.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from '../compiler/build.mjs';
import { LEAD_EMAIL } from '../compiler/tracking.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = {
  stage: 'staging',
  domains: { staging: 'new.example.com', production: 'example.com' },
  home: 'Main',
  routes: {},
  tracking: { metaPixelId: '111', googleAdsId: 'AW-222' },
};

const page = (body, logic = 'class Component extends DCLogic {}', props = '{}') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>T</title><script src="./support.js"></script></head>
<body><x-dc>${body}</x-dc>
<script type="text/x-dc" data-dc-script data-props='${props}'>${logic}</script></body></html>`;

const vals = (obj) => `class Component extends DCLogic { renderVals() { return ${obj}; } }`;

function site(files, config = CONFIG) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), content);
  }
  const res = build({ root, config });
  return { ...res, read: (f) => fs.readFileSync(path.join(root, 'dist', f), 'utf8') };
}

const ok = (files, config) => {
  const s = site(files, config);
  assert.deepEqual(s.errors, []);
  return s;
};
const fails = (files, pattern) => {
  const s = site(files);
  assert.ok(s.errors.some((e) => pattern.test(e)), `expected an error matching ${pattern}, got:\n${s.errors.join('\n')}`);
};

test('text holes, dotted paths and literals', () => {
  const s = ok({ 'src/Main.dc.html': page('<p>{{ user.name }}/{{n}}/{{ true }}/{{ 7 }}</p>', vals("{ user: { name: 'Ana' }, n: 0 }")) });
  assert.match(s.read('index.html'), /<p>Ana\/0\/true\/7<\/p>/);
});

test('an expression in a hole is an error', () => {
  fails({ 'src/Main.dc.html': page('<p>{{ a + b }}</p>') }, /is an expression/);
});

test('attribute holes: whole value, interpolated, literal', () => {
  const s = ok({ 'src/Main.dc.html': page('<div class="box {{cls}}" data-n="{{n}}" title="plain"></div>', vals("{ cls: 'on', n: 3 }")) });
  assert.match(s.read('index.html'), /<div class="box on" data-n="3" title="plain"><\/div>/);
});

test('sc-if and sc-for with $index and per-item paths', () => {
  const s = ok({
    'src/Main.dc.html': page(
      '<sc-if value="{{show}}"><b>yes</b></sc-if><sc-if value="{{hide}}"><i>no</i></sc-if><ul><sc-for list="{{items}}" as="it"><li>{{$index}}:{{it.label}}</li></sc-for></ul>',
      vals("{ show: true, hide: false, items: [{ label: 'a' }, { label: 'b' }] }"),
    ),
  });
  const html = s.read('index.html');
  assert.match(html, /<b>yes<\/b>/);
  assert.doesNotMatch(html, /<i>no<\/i>/);
  assert.match(html, /<li>0:a<\/li><li>1:b<\/li>/);
});

test('events become handlers; onChange on an input fires on every keystroke', () => {
  const s = ok({ 'src/Main.dc.html': page('<input value="{{v}}" onChange="{{set}}"><button onClick="{{go}}">x</button>', vals("{ v: '', set: () => {}, go: () => {} }")) });
  const html = s.read('index.html');
  assert.match(html, /"oninput":\{"h":\{"p":\["set"\]\}\}/);
  assert.match(html, /"onclick":\{"h":\{"p":\["go"\]\}\}/);
});

test('an event bound to anything but one hole is an error', () => {
  fails({ 'src/Main.dc.html': page('<button onClick="alert(1)">x</button>') }, /must be a single \{\{handler\}\}/);
});

test('boolean attributes written bare stay on', () => {
  const s = ok({ 'src/Main.dc.html': page('<form novalidate><input required></form>') });
  assert.match(s.read('index.html'), /<input required/);
});

test('links between artboards become routes; dead links fail', () => {
  const s = ok(
    {
      'src/Main.dc.html': page('<a href="Trial.dc.html">t</a><a href="Trial.dc.html#f">f</a><a href="#top">a</a><a href="/privacy-policy">p</a>'),
      'src/Trial.dc.html': page('<a href="/Main.dc.html">home</a><form id="f"></form>'),
      'static/privacy-policy.html': '<html><head></head><body></body></html>',
    },
    { ...CONFIG, routes: { Trial: '/start-free-trial' } },
  );
  const html = s.read('index.html');
  assert.match(html, /href="\/start-free-trial"/);
  assert.match(html, /href="\/start-free-trial#f"/);
  assert.match(s.read('start-free-trial.html'), /href="\/"/);
  fails({ 'src/Main.dc.html': page('<a href="Nope.dc.html">x</a>') }, /no artboard Nope\.dc\.html/);
  fails({ 'src/Main.dc.html': page('<a href="pricing">x</a>') }, /goes nowhere/);
});

test('dc-import mounts the sibling artboard with camelCased props', () => {
  const s = ok({
    'src/Main.dc.html': page('<dc-import name="Card" card-title="Hello" hint-size="100%,10px"></dc-import>'),
    'src/Card.dc.html': page('<h2>{{t}}</h2>', 'class Component extends DCLogic { renderVals() { return { t: this.props.cardTitle }; } }'),
  });
  assert.match(s.read('index.html'), /<h2>Hello<\/h2>/);
  fails({ 'src/Main.dc.html': page('<dc-import name="Ghost"></dc-import>') }, /has no Ghost\.dc\.html/);
});

test('data-props defaults reach this.props', () => {
  const s = ok({ 'src/Main.dc.html': page('<p>{{w}}</p>', 'class Component extends DCLogic { renderVals() { return { w: this.props.weight }; } }', '{"weight":{"editor":"text","default":"400"},"$preview":{"width":1}}') });
  assert.match(s.read('index.html'), /<p>400<\/p>/);
});

test('helmet styles and links go to <head>; style text is kept verbatim', () => {
  const s = ok({ 'src/Main.dc.html': page('<helmet><style>a > b { color: red }</style></helmet><p>x</p>') });
  assert.match(s.read('index.html'), /<head>[\s\S]*a > b \{ color: red \}[\s\S]*<\/head>/);
});

test('unsupported syntax and scripts fail', () => {
  fails({ 'src/Main.dc.html': page('<sc-switch></sc-switch>') }, /not supported by the site compiler/);
  fails({ 'src/Main.dc.html': page('<script>alert(1)</script>') }, /not allowed/);
});

test('only artboards and their assets may sit in src/, and no comments', () => {
  fails({ 'src/Main.dc.html': page('<p>x</p>'), 'src/x.js': '' }, /src\/x\.js: this kind of file/);
  fails({ 'src/Main.dc.html': page('<p>x</p>'), 'src/canvas.json': '{}' }, /canvas\.json holds the canvas notes/);
  fails({ 'src/Main.dc.html': page('<!-- note --><p>x</p>') }, /HTML comment/);
});

test('a missing asset fails, including CSS url()', () => {
  fails({ 'src/Main.dc.html': page('<div style="background: url(logos/a.png)"></div>') }, /"logos\/a\.png" is not a file/);
  ok({ 'src/Main.dc.html': page('<div style="background: url(logos/a.png)"></div>'), 'src/logos/a.png': 'png' });
});

test('staging: noindex and tags that send nothing; production: live events', () => {
  const files = { 'src/Main.dc.html': page('<p>x</p>') };
  const staging = ok(files).read('index.html');
  assert.match(staging, /noindex/);
  assert.doesNotMatch(staging, /fbq\('track'/);
  assert.doesNotMatch(staging, /gtag\('config'/);
  assert.match(staging, /autoConfig',false/);
  const prod = ok(files, { ...CONFIG, stage: 'production' }).read('index.html');
  assert.doesNotMatch(prod, /noindex/);
  assert.match(prod, /fbq\('track','PageView'\)/);
  assert.match(prod, /gtag\('config','AW-222'\)/);
  assert.match(prod, /rel="canonical" href="https:\/\/example\.com\/"/);
});

test('syntax the compiler would silently drop fails instead', () => {
  fails({ 'src/Main.dc.html': page('<sc-for list="{{xs}}" as="a.b"></sc-for>') }, /one plain name/);
  fails({ 'src/Main.dc.html': page('<p>{{ open</p>') }, /no matching "\}\}"/);
  fails({ 'src/Main.dc.html': page('<my-widget></my-widget>') }, /<my-widget> is not supported/);
  fails({ 'src/Main.dc.html': page('<dc-import name="Card"><p>lost</p></dc-import>'), 'src/Card.dc.html': page('<p>c</p>') }, /must be empty/);
  fails({ 'src/Main.dc.html': page('<p>x</p>').replace('<body>', '<body class="dark">') }, /<body class> is not supported/);
  fails({ 'src/Main.dc.html': page('<helmet><style>/* note */ a{}</style></helmet>') }, /CSS comment/);
});

test('two artboards on one route fail', () => {
  const s = site({ 'src/Main.dc.html': page('<p>x</p>'), 'src/Demo.dc.html': page('<p>d</p>'), 'src/Other.dc.html': page('<p>o</p>') }, { ...CONFIG, routes: { Other: '/demo' } });
  assert.ok(s.errors.some((e) => /claimed by both/.test(e)), s.errors.join('\n'));
});

test('rendered output is checked: links, anchors and files from renderVals()', () => {
  fails({ 'src/Main.dc.html': page('<a href="{{to}}">x</a>', vals("{ to: 'Trial.dc.html' }")), 'src/Trial.dc.html': page('<p>t</p>') }, /comes from renderVals/);
  fails({ 'src/Main.dc.html': page('<img src="{{logo}}" alt="">', vals("{ logo: 'logos/missing.png' }")) }, /"logos\/missing\.png" is not a page or a file/);
  fails({ 'src/Main.dc.html': page('<a href="#nowhere">x</a>') }, /no element with id="nowhere"/);
  ok({ 'src/Main.dc.html': page('<a href="#here">x</a><section id="here"></section>') });
});

test('static/ holds only top-level pages; dotfiles are ignored', () => {
  fails({ 'src/Main.dc.html': page('<p>x</p>'), 'static/logo.png': 'x' }, /only top-level \.html pages/);
  ok({ 'src/Main.dc.html': page('<p>x</p>'), 'src/.DS_Store': 'x', 'src/logos/.DS_Store': 'x' });
});

test('ViewContent and AddToCart key on the configured route, which must exist; Lead on a valid submit', () => {
  const files = { 'src/Main.dc.html': page('<p>x</p>'), 'src/Trial.dc.html': page('<p>t</p>') };
  const cfg = { ...CONFIG, stage: 'production', routes: { Trial: '/start-free-trial' }, tracking: { ...CONFIG.tracking, viewContentRoute: '/start-free-trial' } };
  const html = ok(files, cfg).read('index.html');
  assert.match(html, /location\.pathname\.indexOf\("\/start-free-trial"\)===0\)fbq\('track','ViewContent'\)/);
  assert.match(html, /a\.pathname\.indexOf\("\/start-free-trial"\)===0\)fbq\('track','AddToCart'\)/);
  assert.doesNotMatch(html, /mkt-/);
  assert.doesNotMatch(ok(files, { ...cfg, stage: 'staging' }).read('index.html'), /AddToCart|'Lead'/);
  const s = site(files, { ...cfg, tracking: { ...cfg.tracking, viewContentRoute: '/gone' } });
  assert.ok(s.errors.some((e) => /viewContentRoute "\/gone" is not a page/.test(e)), s.errors.join('\n'));
});

// Runs one injected <script> against a fake page; returns its submit/click listeners.
function runTag(js, ctx = {}) {
  const listeners = {}, added = [];
  const el = { parentNode: { insertBefore: () => {} } };
  const document = {
    createElement: () => ({}),
    getElementsByTagName: () => [el],
    head: { appendChild: (x) => added.push(x) },
    addEventListener: (type, fn) => (listeners[type] = listeners[type] || []).push(fn),
  };
  const c = vm.createContext({ document, location: { pathname: '/start-free-trial' }, ...ctx });
  c.window = c;
  vm.runInContext(js, c);
  const fire = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
  return { c, added, fire };
}
const submit = (value, extra = []) => ({ target: { querySelector: () => ({ value }), elements: [{ name: 'email', type: 'email', value }, ...extra] } });
// a@b passes the browser's type=email check but not the forms' own rule.
const SUBMITS = [submit('a@b'), submit(' a@b.co ', [{ name: 'company', type: 'text', value: ' Acme ' }, { name: 'website', type: 'url', value: 'acme.co' }, { name: 'name', type: 'text', value: 'Ana' }, { name: '', type: 'text', value: 'x' }, { name: 'go', type: 'submit', value: 'Send' }]), submit('A@B.CO'), submit('c@d.io', [{ name: 'company', type: 'text', value: '' }])];

test('Marketech tracker: production only; Viewed Page once loaded, Link Clicked to the trial route, Form Submitted once per valid email', () => {
  const files = { 'src/Main.dc.html': page('<p>x</p>'), 'src/Trial.dc.html': page('<p>t</p>') };
  const tracking = { ...CONFIG.tracking, viewContentRoute: '/start-free-trial', marketechWriteKey: 'wk', marketechHubUrl: 'https://hub' };
  const cfg = { ...CONFIG, stage: 'production', routes: { Trial: '/start-free-trial' }, tracking };
  assert.doesNotMatch(ok(files, { ...cfg, stage: 'staging' }).read('index.html'), /Marketech|analytics\.js/);
  const js = ok(files, cfg).read('index.html').match(/<script>(\(function\(\)\{var k=[\s\S]*?)<\/script>/)[1];

  const { c, added, fire } = runTag(js);
  assert.equal(added[0].src, 'https://d2xo6khwzbhes8.cloudfront.net/ft/analytics.js');
  let init;
  c.Marketech.init = (...a) => { init = a; };
  added[0].onload();
  assert.deepEqual(init.slice(0, 2), ['https://hub', 'wk']);
  assert.deepEqual(JSON.parse(JSON.stringify(init[2].destinations)), { google: {} }); // the tracker fills it with gclid and the GA client id
  const calls = [];
  c.Marketech = { track: (...a) => calls.push(a) }; // the loaded tracker replaces the queue stub
  init[2].onInit();

  const link = (href) => ({ target: { closest: () => ({ href, pathname: new URL(href).pathname, textContent: '  Start free\n trial ' }) } });
  fire('click', link('https://example.com/start-free-trial'));
  fire('click', link('https://example.com/demo'));
  SUBMITS.forEach((ev) => fire('submit', ev));
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['Viewed Page'],
    ['Link Clicked', { href: 'https://example.com/start-free-trial', text: 'Start free trial' }],
    ['Form Submitted', { email: 'a@b.co', company_name: 'Acme', website_url: 'acme.co', name: 'Ana' }],
    ['Form Submitted', { email: 'c@d.io', company_name: '' }],
  ]);
  const s = site(files, { ...cfg, tracking: { ...tracking, marketechHubUrl: undefined } });
  assert.ok(s.errors.some((e) => /go together/.test(e)), s.errors.join('\n'));
});

test('Meta Lead uses the same rule: once per valid email, never for a@b', () => {
  const html = ok({ 'src/Main.dc.html': page('<p>x</p>') }, { ...CONFIG, stage: 'production' }).read('index.html');
  const js = html.match(/<script>(!function\(f,b,e,v[\s\S]*?)<\/script>/)[1];
  const { c, fire } = runTag(js);
  const before = c.fbq.queue.length;
  SUBMITS.forEach((ev) => fire('submit', ev));
  const leads = c.fbq.queue.slice(before).filter((a) => a[0] === 'track' && a[1] === 'Lead');
  assert.equal(leads.length, 2);
});

test('the canvas Trial and Demo forms still enforce the lead email rule', () => {
  for (const f of ['Trial', 'Demo']) {
    const src = fs.readFileSync(path.join(here, '..', 'src', `${f}.dc.html`), 'utf8');
    assert.ok(src.includes(LEAD_EMAIL), `src/${f}.dc.html no longer uses ${LEAD_EMAIL}; update LEAD_EMAIL in compiler/tracking.mjs to match`);
  }
});

test('redirects: old URLs, nested too, forward to a page keeping the query; bad ones fail', () => {
  const files = { 'src/Main.dc.html': page('<p>x</p>'), 'src/Case-A.dc.html': page('<p>a</p>') };
  const html = ok(files, { ...CONFIG, redirects: { '/case-study/a-b': '/case-a', '/cases': '/' } }).read('case-study/a-b.html');
  assert.match(html, /noindex/);
  assert.doesNotMatch(html, /fbq|gtag/);
  let to;
  const loc = { search: '?utm_source=ad', hash: '#top', replace: (u) => (to = u) };
  vm.runInNewContext(html.match(/<script>([^<]*)<\/script>/)[1], { location: loc });
  assert.equal(to, '/case-a?utm_source=ad#top');
  assert.match(html, /<noscript><meta http-equiv="refresh"/);
  const s = site(files, { ...CONFIG, redirects: { '/Bad_Path': '/', '/case-a': '/', '/old': '/gone', '/index': '/', '/case-a/old': '/' } });
  for (const re of [/"\/Bad_Path" must look like/, /"\/case-a" is a page of the site/, /goes to "\/gone", which is not a page/, /"\/index" would overwrite/, /"\/case-a\/old" sits under the page \/case-a/]) {
    assert.ok(s.errors.some((e) => re.test(e)), s.errors.join('\n'));
  }
});

test('404: a trailing slash is stripped keeping the query; anything else stays on the not-found page', () => {
  const html = ok({ 'src/Main.dc.html': page('<p>x</p>') }).read('404.html');
  assert.match(html, /noindex/);
  const go = (pathname) => {
    let to = null;
    vm.runInNewContext(html.match(/<script>([^<]*)<\/script>/)[1], { location: { pathname, search: '?utm_source=ad', hash: '', replace: (u) => (to = u) } });
    return to;
  };
  assert.equal(go('/case-study/a-b/'), '/case-study/a-b?utm_source=ad');
  assert.equal(go('/nope'), null);
  assert.equal(go('/'), null);
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
test('link previews: og and twitter tags from the title and description; shareImage from static/ or the build fails', () => {
  const files = { 'src/Main.dc.html': page('<p>x</p>').replace('<title>T</title>', '<title>Home | X</title>'), 'static/share.png': PNG };
  const cfg = { ...CONFIG, stage: 'production', pages: { Main: { description: 'About "x"' } }, shareImage: 'share.png' };
  const s = ok(files, cfg);
  const html = s.read('index.html');
  assert.match(html, /<meta property="og:title" content="Home \| X">/);
  assert.match(html, /<meta property="og:description" content="About &quot;x&quot;">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/example\.com\/share\.png">/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
  assert.ok(s.read('share.png').length > 0);
  assert.match(ok({ 'src/Main.dc.html': page('<p>x</p>') }).read('index.html'), /twitter:card" content="summary"/);
  for (const shareImage of ['missing.png', 'share.gif', 'fake.png', 'Share Image.png']) {
    const bad = site({ ...files, 'static/share.gif': 'GIF89a', 'static/fake.png': 'not a png', 'static/Share Image.png': PNG }, { ...cfg, shareImage });
    assert.ok(bad.errors.some((e) => /shareImage .* must be a PNG or JPEG/.test(e)), shareImage + ': ' + bad.errors.join('\n'));
  }
  const typo = site(files, { ...cfg, pages: { Mian: { description: 'x' } } });
  assert.ok(typo.errors.some((e) => /pages "Mian" matches no artboard or static page/.test(e)), typo.errors.join('\n'));
});

test('golden: the approved canvas still compiles to the same pages', () => {
  const root = path.join(here, 'fixtures');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-'));
  const res = build({ root, out: path.relative(root, out) });
  assert.deepEqual(res.errors, []);
  for (const p of res.pages) {
    const got = fs.readFileSync(path.join(out, p.file), 'utf8');
    const want = path.join(here, 'golden', p.file);
    if (process.env.UPDATE_GOLDEN) fs.mkdirSync(path.dirname(want), { recursive: true }), fs.writeFileSync(want, got);
    assert.equal(got, fs.readFileSync(want, 'utf8'), `${p.file} changed; review it, then UPDATE_GOLDEN=1 npm test`);
  }
});
