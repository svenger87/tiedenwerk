/**
 * Feed parsing, shared by the news list, feed discovery and reader mode.
 *
 * This lived inline in `api/news/route.ts` and understood exactly one
 * shape: RSS `<item>`. That was fine while every source came from the
 * curated catalog, which is all RSS. Custom feeds aren't — a good share
 * of the web (anything Blogger, Hugo's default, most GitHub feeds) is
 * Atom, and those would have parsed as zero items with no error to show
 * for it. So Atom `<entry>` and RDF (RSS 1.0) are handled here too.
 *
 * Deliberately still regex-based rather than a real XML parser. Feeds in
 * the wild are frequently not well-formed, and a strict parser fails the
 * whole document on one stray ampersand where this degrades to skipping
 * the item it appeared in. Nothing here is rendered as HTML — titles and
 * descriptions go through `stripHtml` and are rendered as React text.
 */

/**
 * Default ceiling when a caller doesn't specify one. The news route sets
 * its own; this only bounds ad-hoc parses such as feed discovery.
 */
const MAX_ITEMS_PER_FEED = 50;

export interface ParsedFeedItem {
  title: string;
  link: string;
  pubDate: string;
  description: string;
  image: string;
  category: string;
}

export interface ParsedFeed {
  /** The feed's own title, used to pre-fill the name field on save. */
  title: string;
  items: ParsedFeedItem[];
}

export function decodeHtmlEntities(text: string): string {
  // Decode `&amp;` LAST. Decoding it first would convert `&amp;lt;`
  // (literal "&lt;" — which the original feed wanted shown as text)
  // into `&lt;` and then into `<`, double-decoding past the original
  // intent. Doing it last preserves single-pass-decode semantics.
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Elements whose content is not text to read. */
const NOT_TEXT = /^(?:script|style|noscript|iframe|svg|template|audio|video)$/;

/** Where the tag starting at `from` ends (past its `>`, not one inside a quoted value), or -1. */
function tagEnd(html: string, from: number): number {
  const step = />|=\s*(["'])/g;
  step.lastIndex = from;
  for (let m = step.exec(html); m; m = step.exec(html)) {
    if (!m[1]) return step.lastIndex;
    const quote = html.indexOf(m[1], step.lastIndex);
    if (quote === -1) return -1;
    step.lastIndex = quote + 1;
  }
  return -1;
}

/**
 * The text of a piece of HTML, for a React text node: tags, comments and
 * scripts out, whitespace collapsed.
 *
 * One pass, not an HTML parser: building a DOM out of 64 KB of nested tags
 * took 50 seconds, and a feed decides what is in here. What it leaves never
 * contains the start of a tag, `<scr<x>ipt>` included.
 */
export function stripHtml(text: string): string {
  const out: string[] = [];
  let at = 0;
  while (at < text.length) {
    const lt = text.indexOf("<", at);
    if (lt === -1) {
      out.push(text.slice(at));
      break;
    }
    out.push(text.slice(at, lt));
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    const next = text[lt + 1] ?? "";
    if (!/[a-z/!?]/i.test(next)) {
      // "5 < 6" is text; a "<" right before another one or at the end is not.
      if (next && next !== "<") out.push("<");
      at = lt + 1;
      continue;
    }
    const end = tagEnd(text, lt + 1);
    if (end === -1) break; // cut off inside a tag
    at = end;
    const name = /^[a-z]+/i.exec(text.slice(lt + 1, lt + 12))?.[0].toLowerCase() ?? "";
    if (NOT_TEXT.test(name) && text[end - 2] !== "/") {
      const close = indexOfIgnoringCase(text, `</${name}`, end);
      if (close === -1) break;
      at = close;
    }
  }
  return out.join("").replace(/\s+/g, " ").trim();
}

/**
 * Everything below reads the document by moving forward through it, and
 * stops at the first thing that never closes. A pattern like
 * `<item[^>]*>[\s\S]*?</item>` looks right and is not: for every `<item>`
 * without an end tag it scans to the end of the document again, and a few
 * hundred kilobytes of those held the whole server up for seconds
 * (parsing is synchronous, so no timeout helps). The routes read up to 8 MB.
 */

/** The next `<name …>` tag from `from`: where it starts, and where its `>` ends. */
function nextTag(xml: string, name: string, from: number): { start: number; end: number } | null {
  const open = new RegExp(`<${name}(?=[\\s/>])`, "gi");
  open.lastIndex = from;
  const m = open.exec(xml);
  if (!m) return null;
  const close = xml.indexOf(">", open.lastIndex);
  return close === -1 ? null : { start: m.index, end: close + 1 };
}

/** Where the literal end marker next occurs from `from`, whatever its case, or -1. */
function indexOfIgnoringCase(xml: string, marker: string, from: number): number {
  const search = new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  search.lastIndex = from;
  return search.exec(xml)?.index ?? -1;
}

/** Every complete `<name>…</name>` block, and the document without them. */
function takeBlocks(xml: string, name: string): { blocks: string[]; rest: string } {
  const blocks: string[] = [];
  const rest: string[] = [];
  const endTag = `</${name}>`;
  let at = 0;
  for (;;) {
    const open = nextTag(xml, name, at);
    const end = open ? indexOfIgnoringCase(xml, endTag, open.end) : -1;
    if (!open || end === -1) break;
    blocks.push(xml.slice(open.end, end));
    rest.push(xml.slice(at, open.start));
    at = end + endTag.length;
  }
  rest.push(xml.slice(at));
  return { blocks, rest: rest.join("") };
}

/**
 * Read a simple element's text, CDATA or not, tolerating attributes.
 * Atom writes `<title type="text">`, RSS usually writes a bare `<title>`.
 */
function tag(xml: string, name: string): string {
  const open = nextTag(xml, name, 0);
  if (!open) return "";
  if (xml.startsWith("<![CDATA[", open.end)) {
    const end = indexOfIgnoringCase(xml, `]]></${name}>`, open.end);
    if (end !== -1) return xml.slice(open.end + "<![CDATA[".length, end);
  }
  const end = indexOfIgnoringCase(xml, `</${name}>`, open.end);
  return end === -1 ? "" : xml.slice(open.end, end);
}

/** `name="value"`, `name='value'`, or HTML's bare `name=value`. */
const ATTRIBUTE = /\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** The attributes of each `<element …>` tag, one tag at a time. */
function* tagAttributes(xml: string, element: string): Generator<Record<string, string>> {
  for (let open = nextTag(xml, element, 0); open; open = nextTag(xml, element, open.end)) {
    const attributes: Record<string, string> = {};
    for (const m of xml.slice(open.start, open.end).matchAll(ATTRIBUTE)) {
      attributes[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4];
    }
    yield attributes;
  }
}

/** Attribute lookup on the first matching self-closing-ish element. */
function attr(xml: string, element: string, name: string): string {
  for (const attributes of tagAttributes(xml, element)) {
    if (attributes[name] !== undefined) return attributes[name];
  }
  return "";
}

const PICTURE_FILE = /\.(?:jpg|jpeg|png|webp)/i;

function pickImage(itemXml: string, description: string): string {
  let enclosure = "";
  let enclosureByType = "";
  for (const { url, type } of tagAttributes(itemXml, "enclosure")) {
    if (!url) continue;
    if (PICTURE_FILE.test(url)) {
      enclosure = url;
      break;
    }
    if (!enclosureByType && /^image\//i.test(type ?? "")) enclosureByType = url;
  }
  const found =
    enclosure || enclosureByType || attr(itemXml, "media:content", "url") || attr(itemXml, "media:thumbnail", "url");
  if (found) return found;
  for (const m of description.matchAll(/src=["']([^"']*)["']/gi)) {
    if (PICTURE_FILE.test(m[1])) return m[1];
  }
  return "";
}

/**
 * The Atom `<link>` we want is the alternate HTML one. Atom feeds carry
 * several — `rel="self"` points at the feed itself, and taking that
 * would send every "read article" click back to the XML.
 */
function atomLink(entryXml: string): string {
  let fallback = "";
  for (const { href, rel: rawRel } of tagAttributes(entryXml, "link")) {
    if (!href) continue;
    const rel = rawRel?.toLowerCase();
    if (rel === "alternate" || !rel) return href;
    if (rel !== "self" && rel !== "hub" && !fallback) fallback = href;
  }
  return fallback || tag(entryXml, "link").trim();
}

const FEED_TYPES = new Set(["application/rss+xml", "application/atom+xml", "application/feed+json"]);

/** Find a feed link in an HTML page, resolved against the page URL. */
export function findFeedLink(html: string, pageUrl: string): string | null {
  for (const { rel, type, href } of tagAttributes(html, "link")) {
    if (!href || !FEED_TYPES.has((type ?? "").toLowerCase())) continue;
    if (!(rel ?? "").toLowerCase().split(/\s+/).includes("alternate")) continue;
    try {
      return new URL(decodeHtmlEntities(href), pageUrl).href;
    } catch {
      continue;
    }
  }
  return null;
}

function parseItems(rss: string[], entries: string[], maxItems: number): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = [];

  // RSS 2.0 / RDF `<item>` first, then Atom `<entry>`. A document is
  // one or the other in practice.
  const atom = rss.length === 0;
  const blocks = (atom ? entries : rss).map((xml) => ({ xml, atom }));

  for (const block of blocks) {
    const title = tag(block.xml, "title");
    if (!title.trim()) continue;

    const description = block.atom
      ? tag(block.xml, "summary") || tag(block.xml, "content")
      : tag(block.xml, "description") || tag(block.xml, "content:encoded");

    const link = block.atom ? atomLink(block.xml) : tag(block.xml, "link").trim();

    const pubDate = block.atom
      ? tag(block.xml, "published") || tag(block.xml, "updated")
      : tag(block.xml, "pubDate") || tag(block.xml, "dc:date");

    const category = block.atom
      ? attr(block.xml, "category", "term")
      : tag(block.xml, "category");

    items.push({
      title: stripHtml(decodeHtmlEntities(title)),
      link: decodeHtmlEntities(link).trim(),
      pubDate: pubDate.trim(),
      description: stripHtml(decodeHtmlEntities(description)),
      image: pickImage(block.xml, description),
      category: stripHtml(decodeHtmlEntities(category)),
    });

    if (items.length >= maxItems) break;
  }

  return items;
}

/**
 * Parse a feed document.
 *
 * Returns `null` when the input isn't a feed at all — that's the signal
 * discovery uses to decide "this is a web page, go looking for a
 * `<link rel=alternate>`". A real feed that happens to be empty returns
 * an empty item list, which is a different thing and reported as such.
 */
export function parseFeed(xml: string, maxItems = MAX_ITEMS_PER_FEED): ParsedFeed | null {
  const head = xml.slice(0, 4096);
  const isFeed =
    /<rss[\s>]/i.test(head) ||
    /<rdf:RDF[\s>]/i.test(head) ||
    /<feed[\s>]/i.test(head);
  if (!isFeed) return null;

  // The feed title is the first <title> outside any item/entry, so read
  // it from the document with item blocks removed.
  const items = takeBlocks(xml, "item");
  const entries = takeBlocks(items.rest, "entry");

  return {
    title: stripHtml(decodeHtmlEntities(tag(entries.rest, "title"))),
    items: parseItems(items.blocks, entries.blocks, maxItems),
  };
}
