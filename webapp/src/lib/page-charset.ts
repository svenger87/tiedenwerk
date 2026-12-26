/**
 * A decoder for a fetched page, in the character set the page is written in.
 * Everything was read as UTF-8, so an older Latin-1 page's "Käsespätzle"
 * arrived with replacement characters.
 *
 * In a browser's order: a byte order mark, the Content-Type header, the
 * page's own <meta>, UTF-8. A name nobody knows counts as not said.
 */
export function pageDecoder(contentType: string | null, start: Uint8Array): TextDecoder {
  const bom =
    start[0] === 0xfe && start[1] === 0xff ? "utf-16be"
    : start[0] === 0xff && start[1] === 0xfe ? "utf-16le"
    : start[0] === 0xef && start[1] === 0xbb && start[2] === 0xbf ? "utf-8"
    : undefined;

  // The markup around the name is ASCII in every set a <meta> can name.
  const head = new TextDecoder("latin1").decode(start.subarray(0, META_BYTES));
  const meta = head.match(/<meta\b[^>]*?\bcharset\s*=\s*["']?\s*([^\s"'/>;]+)/i)?.[1];
  const header = contentType?.match(/\bcharset\s*=\s*["']?\s*([^\s"';]+)/i)?.[1];

  for (const label of [bom, header, meta]) {
    if (!label) continue;
    try {
      return new TextDecoder(label);
    } catch {
      // Not a character set: ask the next one.
    }
  }
  return new TextDecoder();
}

/** How far into a page its <meta charset> is looked for. The standard says 1024; not every page keeps to it. */
export const META_BYTES = 4096;
