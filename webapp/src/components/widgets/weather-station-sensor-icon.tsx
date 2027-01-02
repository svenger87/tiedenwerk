import { House, Leaf, Sprout, Thermometer, Warehouse, Waves, type LucideIcon } from "lucide-react";
import { sensorPlace, type SensorPlace } from "@/lib/weather-station/sensor-place";

const PLACE_ICON: Record<SensorPlace, LucideIcon> = {
  greenhouse: Sprout, shed: Warehouse, water: Waves, outdoors: Leaf, indoors: House, other: Thermometer,
};

/** The icon that suits a sensor's name. */
export function SensorIcon({ name }: { name: string | undefined }) {
  const Icon = PLACE_ICON[sensorPlace(name)];
  return <Icon className="size-5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />;
}
