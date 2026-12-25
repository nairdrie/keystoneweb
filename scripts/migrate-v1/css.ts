/** Cut v1's 380 KB stylesheet down to the rules the converted pages can match. */
import postcss, { type AtRule, type Rule } from 'postcss';
import { load } from 'cheerio';
import type { Element } from 'domhandler';

export interface Used { classes: Set<string>; tags: Set<string>; ids: Set<string>; attrs: Set<string> }

export function usedIn(html: string): Used {
  const $ = load(html);
  // Tags the owner can add to text, or v2 adds itself.
  const used: Used = { classes: new Set(), tags: new Set(['html', 'body', 'main', 'a', 'em', 'strong', 'b', 'i', 'u', 's', 'br', 'span', 'mark', 'sup', 'sub', 'small']), ids: new Set(), attrs: new Set(['class', 'id', 'style', 'hidden', 'data-ks-form-state', 'aria-current']) };
  $('*').each((_, n) => {
    const el = n as Element;
    used.tags.add(el.tagName.toLowerCase());
    for (const [name, value] of Object.entries(el.attribs)) {
      used.attrs.add(name);
      used.attrs.add(`${name}=${value}`);
      if (name === 'class') value.split(/\s+/).forEach((c) => c && used.classes.add(c));
      if (name === 'id') used.ids.add(value);
    }
  });
  return used;
}

const unescape = (s: string) => s.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, '$1');

/** Could this selector match? Only says no when a class, tag, id or attribute it needs isn't on any page. */
export function canMatch(selector: string, used: Used): boolean {
  let s = selector;
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, ''); }
  for (const m of s.matchAll(/(?<!\\)\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*["']?([^"'\]]*)["']?)?[^\]]*\]/g)) {
    if (m[2] === '=' ? !used.attrs.has(`${m[1]}=${m[3]}`) && !['data-ks-form-state', 'aria-current'].includes(m[1]) : !used.attrs.has(m[1])) return false;
  }
  s = s.replace(/(?<!\\)\[[^\]]*\]/g, '');
  for (const m of s.matchAll(/\.((?:\\[0-9a-f]{1,6}\s?|\\.|[\w-]|[^\x00-\x7f])+)/gi)) {
    const c = unescape(m[1]);
    if (!used.classes.has(c) && !/^ks-(js|mode-)/.test(c)) return false;
  }
  s = s.replace(/\.((?:\\[0-9a-f]{1,6}\s?|\\.|[\w-]|[^\x00-\x7f])+)/gi, '');
  for (const m of s.matchAll(/#([\w-]+)/g)) if (!used.ids.has(m[1])) return false;
  s = s.replace(/#[\w-]+/g, '').replace(/::?[\w-]+(\((?=))?/g, ' ');
  for (const m of s.matchAll(/[a-z][\w-]*/gi)) if (!used.tags.has(m[0].toLowerCase())) return false;
  return true;
}

const inKeyframes = (rule: Rule) => rule.parent?.type === 'atrule' && /keyframes$/i.test((rule.parent as AtRule).name);

export function pruneCss(css: string, used: Used): string {
  const root = postcss.parse(css);
  root.walkComments((c) => { c.remove(); });
  root.walkRules((rule) => {
    if (inKeyframes(rule)) return;
    const keep = rule.selectors.filter((s) => canMatch(s, used));
    if (!keep.length) rule.remove();
    else if (keep.length < rule.selectors.length) rule.selectors = keep;
  });

  // Variables, keyframes, fonts and @property that nothing left refers to. Repeat: variables use variables.
  for (let removed = 1; removed;) {
    removed = 0;
    const text = root.toString();
    const vars = new Set([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]));
    root.walkDecls(/^--/, (d) => { if (!vars.has(d.prop)) { d.remove(); removed++; } });
    root.walkAtRules('property', (a) => { if (!vars.has(a.params.trim())) { a.remove(); removed++; } });
    const values: string[] = [];
    root.walkDecls((d) => { if (/^(animation|--animate|--default|font)/.test(d.prop) && (d.parent as AtRule).name !== 'font-face') values.push(d.value); });
    root.walkAtRules(/keyframes$/i, (a) => { if (!values.some((v) => v.split(/[\s,]+/).includes(a.params.trim()))) { a.remove(); removed++; } });
    root.walkAtRules('font-face', (a) => { a.remove(); removed++; }); // v2 loads the site's Google Fonts itself
    root.walkRules((r) => { if (!r.nodes?.length) { r.remove(); removed++; } });
    root.walkAtRules((a) => { if (a.nodes && !a.nodes.length && a.name !== 'layer') { a.remove(); removed++; } });
  }
  return root.toString().replace(/\s*\n\s*/g, ' ').replace(/\s*([{};])\s*/g, '$1').replace(/;}/g, '}').trim();
}
