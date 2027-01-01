import { createAdminClient } from "@/lib/db/server";
import { getFeaturePlugin } from "@/plugins/feature-registry";

/** Resolve a family's optional feature plugin state from its enabled_plugins setting. */
export async function isFeaturePluginEnabled(familyId: string, pluginId: string): Promise<boolean> {
  const plugin = getFeaturePlugin(pluginId);
  if (!plugin) return false;
  const db = createAdminClient() as any;
  const { data, error } = await db.from("settings").select("value")
    .eq("family_id", familyId).eq("key", "enabled_plugins").maybeSingle();
  // Fail closed on database errors for opt-in capabilities; preserve defaults otherwise.
  if (error) return false;
  const value = data?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return plugin.defaultEnabled;
  return typeof value[pluginId] === "boolean" ? value[pluginId] : plugin.defaultEnabled;
}
