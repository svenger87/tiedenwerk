import { readEntity, type HaEntityLike } from "@/lib/ha/reading";
import { readPowerW } from "@/plugins/energy/model";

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

/**
 * `kind` "power" (the default) returns watts whatever unit the sensor reports,
 * so the box can say "1.2 kW" for a kW sensor; "percent" returns the number as
 * it is. `invert` flips the sign (EnergyConfig.invert).
 */
export function screensaverFigure(
  entityId: string | undefined,
  entities: ReadonlyArray<HaEntityLike & { entity_id: string }> | undefined,
  kind: "power" | "percent" = "power",
  invert = false,
): ScreensaverFigure {
  if (!entityId) return null;
  const entity = entities?.find((e) => e.entity_id === entityId);
  let value: number | null;
  if (kind === "percent") {
    const r = readEntity(entity);
    value = r.kind === "number" && typeof r.value === "number" ? r.value : null;
  } else {
    value = readPowerW(entity);
    if (value !== null && invert) value = -value;
  }
  return value === null ? "unavailable" : value;
}
