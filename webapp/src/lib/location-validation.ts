export function validCoordinates(value: unknown): value is {
  latitude: number; longitude: number; accuracy?: number | null;
  altitude?: number | null; speed?: number | null; heading?: number | null;
  batteryPercent?: number | null; capturedAt: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const finite = (x: unknown): x is number =>
    typeof x === "number" && Number.isFinite(x);

  const latitude = v.latitude;
  const longitude = v.longitude;
  if (!finite(latitude) || latitude < -90 || latitude > 90) return false;
  if (!finite(longitude) || longitude < -180 || longitude > 180) return false;

  const accuracy = v.accuracy;
  if (accuracy != null && (!finite(accuracy) || accuracy < 0 || accuracy > 10000)) return false;
  const altitude = v.altitude;
  if (altitude != null && !finite(altitude)) return false;
  const speed = v.speed;
  if (speed != null && (!finite(speed) || speed < 0)) return false;
  const heading = v.heading;
  if (heading != null && (!finite(heading) || heading < 0 || heading > 360)) return false;
  const batteryPercent = v.batteryPercent;
  if (batteryPercent != null && (!finite(batteryPercent) || !Number.isInteger(batteryPercent) || batteryPercent < 0 || batteryPercent > 100)) return false;

  if (typeof v.capturedAt !== "string" || !Number.isFinite(Date.parse(v.capturedAt))) return false;
  const age = Date.now() - Date.parse(v.capturedAt);
  return age >= -5 * 60_000 && age <= 24 * 60 * 60_000;
}
