import { createAdminClient } from "@/lib/db/server";
import { DEFAULT_LOCALE, LOCALE_COOKIE, type Locale } from "@/i18n/locales";
import { familyContentLanguage, resolveServerLocale } from "@/lib/family-language";
import { SETTINGS_KEYS } from "@/lib/settings-keys";
import { parseRegionSetting } from "@/lib/holidays/region";
import { familyHolidayRegion } from "@/lib/family-time";
import { getIntlLocale } from "@/i18n/intl-locale";
import { clockLocaleFor } from "@/lib/clock-locale";

/**
 * The family's language for everything the server says on its behalf with
 * no request to ask (pushes, crons, assistant texts): its saved `locale`,
 * else the language its holiday region's country speaks, else English
 * (RFC-015 §4.1; the rule is resolveServerLocale in family-language.ts).
 *
 * Until RFC-015 this fell back to German and integration-attention.ts to
 * English, so a family with no saved language got German pushes and
 * English assistant hints. Migration 110 saved the language every family
 * had been getting, so nothing changed for an existing family; a new one
 * starts with its creator's language (src/lib/family-create.ts).
 *
 * Never throws: a lookup failure must not fail a notification batch, so it
 * answers English.
 */
export async function getFamilyLocale(familyId: string, db: ReturnType<typeof createAdminClient> = createAdminClient()): Promise<Locale> {
  try {
    return await familyContentLanguage(familyId, db);
  } catch {
    return DEFAULT_LOCALE;
  }
}

/**
 * The family's language and its Intl tag (RFC-015 §4.3): the language written
 * the way its holiday region writes dates and numbers, for times and numbers
 * the server puts into a push. `clockLocale` is the same tag with the family's
 * 12- or 24-hour clock, for anything with a time in it. Never throws: without
 * the region it is the language's default tag, and without the clock setting
 * 24 hours, as on the screens.
 */
export async function getFamilyFormat(
  familyId: string,
  db: ReturnType<typeof createAdminClient> = createAdminClient(),
): Promise<{ locale: Locale; intlLocale: string; clockLocale: string }> {
  const locale = await getFamilyLocale(familyId, db);
  let region: string | null = null;
  try {
    region = (await familyHolidayRegion(familyId, db))?.code ?? null;
  } catch {
    // The language's default tag.
  }
  let use24Hour = true;
  try {
    const { data } = await db
      .from("settings")
      .select("value")
      .eq("family_id", familyId)
      .eq("key", SETTINGS_KEYS.theme)
      .maybeSingle();
    use24Hour = (data as { value: { use24Hour?: boolean } | null } | null)?.value?.use24Hour !== false;
  } catch {
    // 24 hours.
  }
  const intlLocale = getIntlLocale(locale, region);
  return { locale, intlLocale, clockLocale: clockLocaleFor(intlLocale, use24Hour) };
}

/**
 * The language for a server text a device asked for (a test push, an
 * assistant's status read): the family's language when it has one saved or
 * its region implies one, else the device's cookie, else its
 * Accept-Language, else English.
 */
export async function requestServerLocale(
  request: { headers: Headers; cookies?: { get(name: string): { value: string } | undefined } },
  familyId: string | null,
  db: ReturnType<typeof createAdminClient> = createAdminClient(),
): Promise<Locale> {
  let saved: unknown = null;
  let region: string | null = null;
  if (familyId) {
    try {
      const { data, error } = await db
        .from("settings")
        .select("key, value")
        .eq("family_id", familyId)
        .in("key", [SETTINGS_KEYS.locale, SETTINGS_KEYS.holidayRegion]);
      if (error) throw error;
      for (const row of (data ?? []) as { key: string; value: unknown }[]) {
        if (row.key === SETTINGS_KEYS.locale) saved = row.value;
        else region = parseRegionSetting(row.value)?.code ?? null;
      }
    } catch {
      // The device's own language still applies.
    }
  }
  return resolveServerLocale({
    family: saved,
    region,
    device: request.cookies?.get(LOCALE_COOKIE)?.value ?? null,
    acceptLanguage: request.headers.get("accept-language"),
  });
}
