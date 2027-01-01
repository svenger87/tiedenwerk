"use client";

import { useWeather, useWeatherForecast } from "./use-weather";
import { useClock } from "./use-clock";
import { useIntlLocale } from "./use-intl-locale";
import { useTimeFormat } from "./use-time-format";
import { formatDay } from "@/lib/format-day";
import { toLocalDateKey } from "@/lib/local-date";
import { weatherOld } from "@/lib/weather-age";
import { todayRange, upcomingDays } from "@/lib/weather-today";

/**
 * What Home's weather shows, worked out once for the Weather card and the
 * designed Home's weather box, so the two cannot disagree: the reading,
 * today's range, the days after today, and from when the reading is once it
 * can no longer be refreshed.
 */
export function useHomeWeather() {
  const { data: weather, isPending, error, dataUpdatedAt } = useWeather();
  const { data: forecast } = useWeatherForecast();
  const { formatTime, use24Hour } = useTimeFormat();
  const intlLocale = useIntlLocale();
  // Moves on every minute, so a reading grows old on a screen nobody touches.
  const { instant: now } = useClock(60_000, use24Hour);

  const daily = forecast?.daily;
  const offset = weather?.timezoneOffset;

  let asOf: string | null = null;
  let asOfShort: string | null = null;
  // `updatedAt` is the weather service's. Beside a temperature the family's
  // own station has just measured it would read as the age of that one.
  const measuredAt = weather?.station?.temperature === undefined ? undefined : weather.station.measuredAt;
  if (weather && (error || (!measuredAt && weatherOld(weather, now.getTime())))) {
    const at = new Date(measuredAt ?? weather.updatedAt ?? dataUpdatedAt);
    const time = formatTime(at);
    const day = toLocalDateKey(at) === toLocalDateKey(now) ? null : formatDay(at, intlLocale, "dayMonth");
    asOf = day ? `${day}, ${time}` : time;
    asOfShort = day ?? time;
  }

  return {
    weather,
    isPending,
    error,
    /** Today's range from the forecast and the reading now, not the provider's city spread. */
    range: weather ? todayRange(weather.temp, daily, offset, now) : null,
    /** The days after today, at most six. */
    upcomingDays: upcomingDays(daily, offset, now).slice(0, 6),
    /** From when the reading is, once refreshing it has failed; else null. */
    asOf,
    /** The same for a narrow box: the time, or the day alone once it is not today. */
    asOfShort,
  };
}
