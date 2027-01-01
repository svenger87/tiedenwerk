import { OnDemandModule } from "@/lib/on-demand";

type Messages = Record<string, unknown>;
/** Which words, as the route names them, and where a screen keeps them. */
const PARTS = {
  idle: { query: "", key: "tiedenwerk-idle-texts:" },
  station: { query: "&part=station", key: "tiedenwerk-station-texts:" },
} as const;
type Part = keyof typeof PARTS;

/** What this screen read last, for one that starts while the server is out of reach. */
function kept(part: Part, locale: string): Messages | null {
  try {
    return JSON.parse(window.localStorage.getItem(PARTS[part].key + locale) ?? "null") as Messages | null;
  } catch {
    return null;
  }
}

async function load(part: Part, locale: string): Promise<Messages> {
  try {
    const response = await fetch(`/api/idle-texts?locale=${encodeURIComponent(locale)}${PARTS[part].query}`);
    if (!response.ok) throw new Error(`idle texts: ${response.status}`);
    const texts = (await response.json()) as Messages;
    try {
      window.localStorage.setItem(PARTS[part].key + locale, JSON.stringify(texts));
    } catch {
      // No storage: it is read again next time.
    }
    return texts;
  } catch (error) {
    const last = kept(part, locale);
    if (last) return last;
    throw error;
  }
}

const loaded = new Map<string, OnDemandModule<Messages>>();

function textsOf(part: Part, locale: string): OnDemandModule<Messages> {
  const key = `${part}:${locale}`;
  let texts = loaded.get(key);
  if (!texts) loaded.set(key, (texts = new OnDemandModule(() => load(part, locale), { reloadWhenGone: false })));
  return texts;
}

/** The idle screen's words, fetched like its code: ahead of time, and again until they are there. */
export const idleTexts = (locale: string) => textsOf("idle", locale);

/** The same for what the weather dialog says about a family's own station. */
export const stationTexts = (locale: string) => textsOf("station", locale);
