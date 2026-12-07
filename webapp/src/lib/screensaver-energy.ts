import { readNumber, type HaEntityLike } from "@/plugins/vehicles/entity-read";

/**
 * One figure of the screensaver's energy card: a number, "unavailable" when
 * the sensor is configured but has no reading, or null when no sensor is
 * configured for it (the row is left out).
 *
 * The card used to `parseFloat` the state, so a sensor Home Assistant reported
 * as "unavailable" became NaN and the wall screen read "NaN W" and "NaN%".
 * A configured sensor without a reading now shows a dash.
 */
export type ScreensaverFigure = number | "unavailable" | null;

export function screensaverFigure(
  entityId: string | undefined,
  entities: ReadonlyArray<HaEntityLike & { entity_id: string }> | undefined,
): ScreensaverFigure {
  if (!entityId) return null;
  const reading = readNumber(entities?.find((e) => e.entity_id === entityId));
  return reading ? reading.value : "unavailable";
}
