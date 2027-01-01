"use client";

import { useIsFeaturePluginEnabled } from "@/hooks/use-enabled-feature-plugins";
import LocationMap from "./location-map";


export default function LocationsPage() {
  const familyLocationsEnabled = useIsFeaturePluginEnabled("family-locations");
  if (!familyLocationsEnabled) return null;
  return <LocationMap />;
}
