/**
 * "08:00" / "8:00 AM": the event's start in the family's way of writing a
 * time, on the family's clock. `intlLocale` is the family's Intl tag
 * (getFamilyIntlLocale). Until RFC-015 this was always "de-DE", so an English
 * family read 24-hour times in a push whose words were English.
 *
 * `timeZone` is the family's (familyTimeZone), never the server's: a family
 * whose zone differs from the container's TZ read "starts at 15:00" for a
 * 09:00 appointment.
 */
export function formatEventTime(iso: string, intlLocale: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString(intlLocale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
}
