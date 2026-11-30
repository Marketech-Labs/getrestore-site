// Renders a compiled .dc.html template tree with Preact.
// The build imports it for the server render; every page imports it to hydrate.
// Node shapes (made by compile.mjs):
//   "text"                     literal text
//   {t: parts}                 text with {{holes}}
//   {e, a, c}                  element, attributes, children
//   {e, a, raw}                <style> with its CSS as-is
//   {if: hole, c}              <sc-if>
//   {for: hole, as, c}         <sc-for>
//   {imp: name, a}             <dc-import>
// A hole is {v: literal} or {p: ["dotted", "path"]}. An attribute is a literal,
// {h: hole} (the raw value) or {i: parts} (an interpolated string).

export function createDC({ h, Component, Fragment }) {
  const reg = {};

  const look = (scope, hole) => {
    if ('v' in hole) return hole.v;
    let x = scope[hole.p[0]];
    for (let i = 1; i < hole.p.length && x != null; i++) x = x[hole.p[i]];
    return x;
  };
  const str = (x) => (x == null ? '' : String(x));
  const join = (scope, parts) => parts.map((p) => (typeof p === 'string' ? p : str(look(scope, p)))).join('');

  function attrs(a, scope) {
    const out = {};
    for (const k in a) {
      const v = a[k];
      if (v && typeof v === 'object') {
        if (v.h) {
          const x = look(scope, v.h);
          if (x != null) out[k] = x;
        } else out[k] = join(scope, v.i);
      } else out[k] = v;
    }
    return out;
  }

  function kids(nodes, scope) {
    const out = [];
    for (const n of nodes) {
      if (typeof n === 'string') out.push(n);
      else if (n.t) out.push(join(scope, n.t));
      else if (n.if) {
        if (look(scope, n.if)) out.push(...kids(n.c, scope));
      } else if (n.for) {
        const list = look(scope, n.for);
        if (list) {
          Array.from(list).forEach((item, i) => {
            const s = Object.create(scope);
            s[n.as] = item;
            s.$index = i;
            out.push(...kids(n.c, s));
          });
        }
      } else if (n.imp) out.push(h(reg[n.imp], attrs(n.a, scope)));
      else if (n.raw != null) out.push(h(n.e, { ...attrs(n.a, scope), dangerouslySetInnerHTML: { __html: n.raw } }));
      else out.push(h(n.e, attrs(n.a, scope), ...kids(n.c, scope)));
    }
    // Adjacent strings must be one text node, and empty ones none, or hydration
    // pairs the wrong DOM nodes with the virtual ones.
    const merged = [];
    for (const x of out) {
      if (typeof x === 'string' && typeof merged[merged.length - 1] === 'string') merged[merged.length - 1] += x;
      else merged.push(x);
    }
    return merged.filter((x) => x !== '');
  }

  class DCLogic extends Component {
    renderVals() {
      return {};
    }
    render() {
      return h(Fragment, null, ...kids(this.constructor.tpl, this.renderVals() || {}));
    }
  }

  function define(name, factory, tpl, defaults) {
    const C = factory(DCLogic);
    C.tpl = tpl;
    C.defaultProps = defaults;
    reg[name] = C;
    return C;
  }

  return { DCLogic, define, get: (name) => reg[name] };
}
