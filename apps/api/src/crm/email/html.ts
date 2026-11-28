/**
 * CRM-6 (ADR-032 D15): e-mail HTML is untrusted. Two layers keep it harmless in the console:
 *
 *  1. `neutralizeHtml` (here, before the API answers): removes whole elements that run or load
 *     anything (script, style sheets by link, iframe, object, embed, form, base, meta, svg, math,
 *     template, audio/video/source/track, applet), every `on*` attribute, `srcset`, `style`
 *     values with `url(` / `expression(` / `@import`, every URL attribute except inline
 *     `data:image/…` image sources (so tracking pixels never load: no open tracking), link
 *     targets (an http(s) address stays readable as the link's title; nothing is followed), and
 *     comments / conditional comments.
 *  2. The console shows the result only in an `<iframe sandbox>` without `allow-scripts`,
 *     `allow-same-origin`, popups or navigation, with its own Content-Security-Policy
 *     (`default-src 'none'`): nothing runs or loads even if layer 1 missed something.
 *
 * `htmlToText` turns a message without a text part into readable plain text (lists, snippets,
 * timeline). Neither function is a general HTML parser; layer 2 is the security boundary.
 */

const DROP_WITH_CONTENT = [
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
  "svg",
  "math",
  "audio",
  "video",
  "canvas",
  "select",
  "textarea",
  "title",
  "head",
];
const DROP_TAG_ONLY = [
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "source",
  "track",
  "param",
  "html",
  "body",
  "!doctype",
];

const URL_ATTRS = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "background",
  "poster",
  "xlink:href",
  "cite",
  "longdesc",
  "lowsrc",
  "dynsrc",
  "data",
]);

function safeUrl(attr: string, value: string): string | null {
  // eslint-disable-next-line no-control-regex -- control characters are what is removed here
  const v = value.replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
  if (attr === "src" && /^data:image\/(png|gif|jpe?g|webp);base64,/.test(v)) return value;
  return null;
}

const escapeAttr = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function cleanAttributes(tag: string, raw: string): string {
  const out: string[] = [];
  for (const m of raw.matchAll(ATTR)) {
    const name = (m[1] ?? "").toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (!name || name.startsWith("on") || name === "srcset" || name === "formaction") continue;
    if (name.startsWith("xmlns") || name === "is" || name === "ping" || name === "target") continue;
    if (name === "style") {
      if (/url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|javascript:/i.test(value))
        continue;
    }
    let v = value;
    // Links are not followed from the frame (no click tracking, no remote page in the console):
    // the address of an http(s) link is kept as its title, readable on hover.
    if (name === "href") {
      if (/^\s*https?:\/\//i.test(value)) out.push(`title="${escapeAttr(value)}"`);
      continue;
    }
    if (URL_ATTRS.has(name)) {
      const ok = safeUrl(name, value);
      if (ok === null) continue;
      v = ok;
    }
    if (name === "title" && tag === "a") continue;
    out.push(`${name}="${escapeAttr(v)}"`);
  }
  return out.length ? ` ${out.join(" ")}` : "";
}

/** The message's HTML with active content and remote resources removed (layer 1 above). */
export function neutralizeHtml(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, "");
  for (const tag of DROP_WITH_CONTENT) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), "");
    // An unclosed one: drop it and everything after it (it would swallow the rest anyway).
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*$`, "gi"), "");
  }
  return s.replace(
    /<(\/?)([a-zA-Z!][a-zA-Z0-9:-]*)([^>]*)>/g,
    (_all, slash: string, name: string, attrs: string) => {
      const tag = name.toLowerCase();
      if (DROP_TAG_ONLY.includes(tag) || tag.includes(":")) return "";
      if (slash) return `</${tag}>`;
      const selfClosing = /\/\s*$/.test(attrs);
      return `<${tag}${cleanAttributes(tag, attrs.replace(/\/\s*$/, ""))}${selfClosing ? " /" : ""}>`;
    },
  );
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code =
        e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** Readable plain text of an HTML body (block elements become line breaks). */
export function htmlToText(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of ["script", "style", "head", "title", "template", "svg"]) {
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), "");
  }
  s = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|tr|table|h[1-6]|blockquote|ul|ol|section|article|header|footer)>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(s)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A one-line excerpt of a text. */
export function snippet(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}
