/**
 * An Intl tag that also carries the household's clock: "en-US-u-hc-h23".
 *
 * The language alone decides 12 or 24 hours otherwise, so an English screen
 * showed "6:42 PM" beside a 24-hour header. Everything Intl formats with a
 * time in it takes this tag instead of the plain one: on a screen from
 * useTimeFormat(), on the server from getFamilyFormat().
 */
export function clockLocaleFor(intlLocale: string, use24Hour: boolean): string {
  return new Intl.Locale(intlLocale, { hourCycle: use24Hour ? "h23" : "h12" }).toString();
}
