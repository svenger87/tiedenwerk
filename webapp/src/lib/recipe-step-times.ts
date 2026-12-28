/**
 * The times written in a recipe step ("20–25 Minuten köcheln"), so cooking
 * mode can offer a timer for each. German, English, French and Chinese: a
 * recipe is in the language it was imported in, whatever the screen reads.
 *
 * Of a range the shorter time counts: that is when somebody has to look. What
 * is not clearly a time is left alone, a missing button being less harm than
 * a wrong one.
 */

/** A timer's own limit: MAX_TIMER_SECONDS in lib/timers.ts, which is server-only. recipe-step-times.spec.ts keeps the two equal. */
export const MAX_STEP_SECONDS = 86_400;
/** More buttons than this under one step is a list, not a help. */
const MAX_TIMES = 4;

const FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3 };

const NUMBER = String.raw`(?:\d+\s+\d\/\d|\d\/\d|\d+(?:[.,]\d+)?\s?[½¼¾⅓⅔]?|[½¼¾⅓⅔])`;
const RANGE = String.raw`(?:\s*(?:-|–|—|~|bis(?:\s+zu)?|to|or|oder|ou|à|到|至)\s*${NUMBER})?`;
/** Not the start of a longer word: "5 Minutensteaks" is no time. */
const END = String.raw`(?!\p{Script=Latin})`;
const HOUR = String.raw`(?:(?:stunden?|stdn?|hours?|hrs?|heures?|h)${END}\.?|个?小时|个?钟头)`;
const MINUTE = String.raw`(?:(?:minuten?|minutes?|mins?|mn)${END}\.?|分钟?)`;
const SECOND = String.raw`(?:(?:sekunden?|seconde?s?|sek|secs?)${END}\.?|秒钟?)`;
const AND = String.raw`\s*(?:und\s|and\s|et\s)?\s*`;
/** "1 h 30", as French writes it; not "1 h 30 g". */
const BARE_MINUTES = String.raw`(?<=h)\s?(?<bare>[0-5]\d)(?!\d|\s*(?:°|%|(?:g|kg|ml|cl|dl|l|cm|mm)${END}))`;

const WORDS: [RegExp, number][] = [
  [/dreiviertelstunde/iu, 2700],
  [/viertelstunde|quarter of an hour|quart d['’]heure/iu, 900],
  [/halben? stunde|half an hour|half hour|demi-heure|半个?小时/iu, 1800],
  [/anderthalb stunden|eineinhalb stunden/iu, 5400],
  [/(?:einer?|an|one|une) (?:stunde|hour|heure)/iu, 3600],
  [/(?:einer?|a|one|une) minute/iu, 60],
];

const TIME = new RegExp(
  [
    String.raw`(?<![\p{Script=Latin}\d.,/])(?:`,
    `(?<words>${WORDS.map(([re]) => re.source).join("|")})${END}`,
    `|(?<hours>${NUMBER})${RANGE}[\\s-]*${HOUR}(?:${AND}(?<hoursMinutes>\\d+)[\\s-]*${MINUTE}|${BARE_MINUTES})?`,
    `|(?<minutes>${NUMBER})${RANGE}[\\s-]*${MINUTE}(?:${AND}(?<minutesSeconds>\\d+)[\\s-]*${SECOND})?`,
    `|(?<seconds>${NUMBER})${RANGE}[\\s-]*${SECOND}`,
    ")",
  ].join(""),
  "giu",
);

function toNumber(text: string): number {
  let total = 0;
  for (const part of text.trim().replace(/([½¼¾⅓⅔])/u, " $1").split(/\s+/)) {
    const [over, under] = part.split("/");
    total += FRACTIONS[part] ?? (under ? Number(over) / Number(under) : Number(part.replace(",", ".")));
  }
  return total;
}

/** The times in a step, in seconds, in the order they are written, each once. */
export function stepTimes(text: string): number[] {
  const times: number[] = [];
  for (const { groups: g = {}, 0: whole } of text.matchAll(TIME)) {
    const seconds = Math.round(
      g.words ? (WORDS.find(([re]) => re.test(whole))?.[1] ?? 0)
      : g.hours ? toNumber(g.hours) * 3600 + Number(g.hoursMinutes ?? g.bare ?? 0) * 60
      : g.minutes ? toNumber(g.minutes) * 60 + Number(g.minutesSeconds ?? 0)
      : toNumber(g.seconds),
    );
    if (seconds >= 1 && seconds <= MAX_STEP_SECONDS && !times.includes(seconds)) times.push(seconds);
  }
  return times.slice(0, MAX_TIMES);
}

/** What the timer is called on every screen: the step, then as much of the recipe as fits. */
export function stepTimerLabel(step: string, recipe: string, max: number): string {
  const label = [...`${step} · ${recipe}`];
  return label.length <= max ? label.join("") : `${label.slice(0, max - 1).join("").trimEnd()}…`;
}
