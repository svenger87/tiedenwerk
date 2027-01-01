import { Cloud, Mail, MapPin, Sparkles } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** Optional capability plugins: unlike surface plugins they add no navigation page. */
export type FeaturePlugin = {
  id: string;
  icon: LucideIcon;
  defaultEnabled: boolean;
};

export const FEATURE_PLUGINS: readonly FeaturePlugin[] = [
  { id: "ecowitt", icon: Cloud, defaultEnabled: true },
  { id: "email-notifications", icon: Mail, defaultEnabled: true },
  { id: "family-locations", icon: MapPin, defaultEnabled: true },
  { id: "ai-recipe-images", icon: Sparkles, defaultEnabled: false },
];

export function getFeaturePlugin(id: string) {
  return FEATURE_PLUGINS.find((plugin) => plugin.id === id);
}
