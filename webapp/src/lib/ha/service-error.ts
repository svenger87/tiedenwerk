/**
 * A service call the screens' route refused, with the reason it gave
 * (app/api/homeassistant/services/route.ts): the error code, and for a car
 * whose control is off, the car's name. The failure toast reads it to say
 * why (components/home-assistant/dangerous-action-gate.tsx).
 */
export class HaServiceError extends Error {
  readonly code: string;
  /** The car that refused, for `VEHICLE_CONTROL_OFF`; null when the server named none. */
  readonly vehicle: string | null;

  constructor(code: string, vehicle: unknown = null) {
    super(code);
    this.name = "HaServiceError";
    this.code = code;
    this.vehicle = typeof vehicle === "string" && vehicle.trim() !== "" ? vehicle.trim() : null;
  }
}

/**
 * The error a refused call's JSON body (or `null`, when it was not JSON)
 * stands for. Only a string `error` is a code, so a body of another shape
 * never puts an object or a number where the toast reads a code.
 */
export function serviceErrorFrom(body: unknown): HaServiceError {
  const data = body && typeof body === "object" ? (body as { error?: unknown; vehicle?: unknown }) : {};
  const code = typeof data.error === "string" && data.error !== "" ? data.error : "Service call failed";
  return new HaServiceError(code, data.vehicle);
}

/** The words a refusal gets: a key under `homeAutomation`, and its values. */
export function controlFailedCopy(error: unknown): {
  key: "controlFailed" | "controlFailedVehicleOff" | "controlFailedVehicleOffUnnamed" | "controlFailedNotAllowed";
  values?: { name: string };
} {
  if (!(error instanceof HaServiceError)) return { key: "controlFailed" };
  if (error.code === "VEHICLE_CONTROL_OFF") {
    return error.vehicle ? { key: "controlFailedVehicleOff", values: { name: error.vehicle } } : { key: "controlFailedVehicleOffUnnamed" };
  }
  if (error.code === "SERVICE_NOT_ALLOWED" || error.code === "GROUP_SERVICES_REFUSED") return { key: "controlFailedNotAllowed" };
  return { key: "controlFailed" };
}
