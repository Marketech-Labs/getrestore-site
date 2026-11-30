// Compiles one .dc.html artboard (the claude.ai Design canvas format) into a
// template tree for dc-runtime.js. Syntax reference: the Design type's
// format.md. Anything this file does not understand is an error, never a
// silent drop, so a page never ships half-rendered.
import { parse, serializeOuter } from 'parse5';

const PATH = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$/;
const WHOLE = /^\s*\{\{([^{}]*)\}\}\s*$/;
const HOLES = /\{\{([^{}]*)\}\}/g;
const BOOL = new Set([
  'required', 'disabled', 'checked', 'hidden', 'autofocus', 'readonly', 'selected', 'multiple',
  'open', 'muted', 'autoplay', 'loop', 'controls', 'playsinline', 'novalidate', 'reversed',
]);
const EXTERNAL = /^(https?:|mailto:|tel:|data:|#|\/\/)/;
const ASSET_ATTRS = { img: ['src'], source: ['src'], video: ['src', 'poster'], audio: ['src'], link: ['href'] };

export const pageName = (file) => file.replace(/^.*\//, '').replace(/\.dc\.html$/, '');

export function routeFor(name, config) {
  if (config.routes && config.routes[name]) return config.routes[name];
  return name === config.home ? '/' : '/' + name.toLowerCase();
}

export const fileForRoute = (route) => (route === '/' ? 'index.html' : route.slice(1) + '.html');

function parseHole(expr, where, errors) {
  const s = expr.trim();
  if (s === 'true') return { v: true };
  if (s === 'false') return { v: false };
  if (s === 'null') return { v: null };
  if (/^-?\d+(\.\d+)?$/.test(s)) return { v: Number(s) };
  if (/^'[^']*'$|^"[^"]*"$/.test(s)) return { v: s.slice(1, -1) };
  if (PATH.test(s)) return { p: s.split('.') };
  errors.push(`${where}: {{${expr}}} is an expression. Only a name such as {{item.label}} is allowed; compute the value in renderVals().`);
  return { v: '' };
}

// "a {{b}} c" -> ["a ", {p:["b"]}, " c"]; a string with no holes stays a string.
function parts(text, where, errors) {
  if (!text.includes('{{')) return text;
  if (text.replace(HOLES, '').includes('{{')) errors.push(`${where}: a "{{" with no matching "}}".`);
  const out = [];
  let last = 0;
  for (const m of text.matchAll(HOLES)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(parseHole(m[1], where, errors));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const attrName = (a) => (a.prefix ? `${a.prefix}:${a.name}` : a.name);
const attrOf = (n, name) => (n.attrs || []).find((a) => a.name === name)?.value;
const textOf = (n) => (n.childNodes || []).map((c) => (c.nodeName === '#text' ? c.value : '')).join('');

/**
 * @param {string} source  the .dc.html text
 * @param {object} ctx  {file, pages: Set<name>, assets: Set<src-relative path>, routes: {name: route}, staticRoutes: Set<route>}
 * @returns {{name, lang, head: string[], helmet: string[], tree, code, defaults, imports: Set, errors: string[]}}
 */
export function compileDC(source, ctx) {
  const errors = [];
  const name = pageName(ctx.file);
  const where = (n) => `${ctx.file}:${n.sourceCodeLocation?.startLine ?? '?'}`;
  const imports = new Set();
  const helmet = [];

  const checkAsset = (ref, n) => {
    if (!ref || EXTERNAL.test(ref) || ref.includes('{{')) return;
    const p = ref.replace(/^\.?\//, '').replace(/[?#].*$/, '');
    if (!ctx.assets.has(p)) errors.push(`${where(n)}: "${ref}" is not a file in the canvas.`);
  };

  const checkCss = (css, n) => {
    if (css.includes('/*')) errors.push(`${where(n)}: CSS comment. Comments stay in the canvas (the repo is public).`);
    for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) checkAsset(m[1].trim(), n);
  };

  const rewriteLink = (href, n) => {
    if (EXTERNAL.test(href)) return href;
    const dc = /^\/?(?:[^#?]*\/)?([^/#?]+)\.dc\.html(#.*)?$/.exec(href);
    if (dc) {
      if (!ctx.pages.has(dc[1])) errors.push(`${where(n)}: link to "${href}", but there is no artboard ${dc[1]}.dc.html.`);
      return (ctx.routes[dc[1]] || '/') + (dc[2] || '');
    }
    const route = href.replace(/[?#].*$/, '');
    if (route.startsWith('/') && (Object.values(ctx.routes).includes(route) || ctx.staticRoutes.has(route))) return href;
    errors.push(`${where(n)}: link "${href}" goes nowhere. Link to another artboard (Name.dc.html), a site page (/privacy-policy) or a full https:// address.`);
    return href;
  };

  function convertAttrs(n) {
    const a = {};
    for (const at of n.attrs || []) {
      const key = attrName(at);
      if (key.startsWith('hint-')) continue;
      if (/^on/.test(key)) {
        const m = WHOLE.exec(at.value);
        if (!m) {
          errors.push(`${where(n)}: ${key}="${at.value}" must be a single {{handler}} returned by renderVals().`);
          continue;
        }
        // React's onChange fires on every keystroke; the DOM's change event only on blur.
        const ev = key === 'onchange' && (n.tagName === 'input' || n.tagName === 'textarea') ? 'oninput' : key;
        a[ev] = { h: parseHole(m[1], where(n), errors) };
        continue;
      }
      if (key === 'style') checkCss(at.value, n);
      const p = parts(at.value, where(n), errors);
      if (typeof p === 'string') {
        let v = p;
        if (key === 'href' && n.tagName === 'a') v = rewriteLink(v, n);
        if ((ASSET_ATTRS[n.tagName] || []).includes(key)) checkAsset(v, n);
        a[key] = BOOL.has(key.toLowerCase()) && v === '' ? true : v;
      } else if (p.length === 1 && typeof p[0] === 'object') a[key] = { h: p[0] };
      else a[key] = { i: p };
    }
    return a;
  }

  function convert(nodes) {
    const out = [];
    for (const n of nodes) {
      if (n.nodeName === '#comment') continue;
      if (n.nodeName === '#text') {
        const p = parts(n.value, where(n), errors);
        out.push(typeof p === 'string' ? p : { t: p });
        continue;
      }
      const tag = n.tagName;
      if (tag === 'helmet') {
        for (const c of n.childNodes) {
          if (c.nodeName === '#text' && !c.value.trim()) continue;
          if (c.tagName === 'script') errors.push(`${where(c)}: scripts are not allowed. Tracking tags come from site.config.json.`);
          if (c.tagName === 'link') checkAsset(attrOf(c, 'href'), c);
          const html = serializeOuter(c);
          if (html.includes('{{')) errors.push(`${where(c)}: <helmet> content cannot use {{holes}}.`);
          if (c.tagName === 'style') checkCss(textOf(c), c);
          helmet.push(html);
        }
        continue;
      }
      if (tag === 'sc-if') {
        const v = WHOLE.exec(attrOf(n, 'value') || '');
        if (!v) errors.push(`${where(n)}: <sc-if> needs value="{{name}}".`);
        out.push({ if: v ? parseHole(v[1], where(n), errors) : { v: false }, c: convert(n.childNodes) });
        continue;
      }
      if (tag === 'sc-for') {
        const l = WHOLE.exec(attrOf(n, 'list') || '');
        const as = attrOf(n, 'as');
        if (!l || !as || !/^[A-Za-z_$][\w$]*$/.test(as)) errors.push(`${where(n)}: <sc-for> needs list="{{name}}" and as="item" (one plain name).`);
        out.push({ for: l ? parseHole(l[1], where(n), errors) : { v: [] }, as: as || 'item', c: convert(n.childNodes) });
        continue;
      }
      if (tag.startsWith('sc-')) {
        errors.push(`${where(n)}: <${tag}> is not supported by the site compiler yet. Ask engineering to add it.`);
        continue;
      }
      if (tag === 'dc-import') {
        const child = attrOf(n, 'name');
        if (!child || !ctx.pages.has(child)) {
          errors.push(`${where(n)}: <dc-import name="${child}"> has no ${child}.dc.html.`);
          continue;
        }
        imports.add(child);
        if (n.childNodes.some((c) => c.nodeName !== '#text' || c.value.trim())) errors.push(`${where(n)}: <dc-import> must be empty; its content would be dropped.`);
        const a = convertAttrs({ ...n, attrs: n.attrs.filter((x) => x.name !== 'name') });
        const props = {};
        for (const k in a) props[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = a[k];
        out.push({ imp: child, a: props });
        continue;
      }
      if (tag === 'script' || tag === 'template' || tag === 'iframe') {
        errors.push(`${where(n)}: <${tag}> is not allowed in a page.`);
        continue;
      }
      if (tag === 'style') {
        const css = textOf(n);
        if (css.includes('{{')) errors.push(`${where(n)}: <style> cannot use {{holes}}.`);
        checkCss(css, n);
        out.push({ e: 'style', a: convertAttrs(n), raw: css });
        continue;
      }
      if (tag.includes('-') && n.namespaceURI === 'http://www.w3.org/1999/xhtml') {
        errors.push(`${where(n)}: <${tag}> is not supported by the site compiler yet. Ask engineering to add it.`);
        continue;
      }
      out.push({ e: tag, a: convertAttrs(n), c: convert(n.childNodes) });
    }
    return out;
  }

  const doc = parse(source, { sourceCodeLocationInfo: true });
  const html = doc.childNodes.find((c) => c.tagName === 'html');
  const headEl = html.childNodes.find((c) => c.tagName === 'head');
  const bodyEl = html.childNodes.find((c) => c.tagName === 'body');

  for (const a of html.attrs) if (a.name !== 'lang') errors.push(`${ctx.file}: <html ${a.name}> is not supported; only lang.`);
  for (const a of bodyEl.attrs) errors.push(`${ctx.file}: <body ${a.name}> is not supported; style the page's root element instead.`);

  const head = [];
  let title = '';
  for (const c of headEl.childNodes) {
    if (!c.tagName) continue;
    if (c.tagName === 'script') {
      if (!/support\.js$/.test(attrOf(c, 'src') || '')) errors.push(`${where(c)}: scripts are not allowed. Tracking tags come from site.config.json.`);
      continue;
    }
    if (c.tagName === 'title') title = textOf(c);
    if (c.tagName === 'link') checkAsset(attrOf(c, 'href'), c);
    head.push(serializeOuter(c));
  }

  let xdc = null;
  let script = null;
  for (const c of bodyEl.childNodes) {
    if (c.tagName === 'x-dc') xdc = c;
    else if (c.tagName === 'script' && attrOf(c, 'type') === 'text/x-dc') script = c;
    else if (c.nodeName === '#text' && !c.value.trim()) continue;
    else if (c.nodeName !== '#comment') errors.push(`${where(c)}: content must sit inside <x-dc>.`);
  }
  if (!xdc) errors.push(`${ctx.file}: no <x-dc> element.`);

  let code = 'class Component extends DCLogic {}';
  let defaults = {};
  if (script) {
    code = textOf(script);
    if (!/class\s+Component\s+extends\s+DCLogic\b/.test(code)) errors.push(`${where(script)}: the logic must be "class Component extends DCLogic".`);
    const raw = attrOf(script, 'data-props');
    if (raw) {
      try {
        for (const [k, spec] of Object.entries(JSON.parse(raw))) {
          if (!k.startsWith('$') && spec && 'default' in spec) defaults[k] = spec.default;
        }
      } catch (e) {
        errors.push(`${where(script)}: data-props is not valid JSON (${e.message}).`);
      }
    }
  }

  const tree = xdc ? convert(xdc.childNodes) : [];
  return { name, lang: attrOf(html, 'lang') || 'en', title, head, helmet, tree, code, defaults, imports, errors };
}
