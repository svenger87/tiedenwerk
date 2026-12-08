import type { LiveEnergy } from "@/plugins/energy/model";
import type { EnergyConfig } from "@/types/home-assistant";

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
 * The screensaver's three energy rows, read off the energy model
 * (`liveEnergy`), as the energy page, the Home box and the Home menu read
 * them: power in watts whatever unit the sensor reports ("1.2 kW" for a kW
 * sensor), the sign as configured (`invert`), and the grid from whichever of
 * its sensors are set up — the combined one or import and export apart.
 */
export function screensaverEnergyFigures(
  config: EnergyConfig | null | undefined,
  live: LiveEnergy,
): { solarPower: ScreensaverFigure; batterySoc: ScreensaverFigure; gridPower: ScreensaverFigure } {
  const figure = (configured: boolean, value: number | null): ScreensaverFigure =>
    configured ? (value ?? "unavailable") : null;
  return {
    solarPower: figure(!!config?.solar_power, live.solarW),
    batterySoc: figure(!!config?.battery_soc, live.socPct),
    gridPower: figure(live.nodes.has("grid"), live.gridW),
  };
}
