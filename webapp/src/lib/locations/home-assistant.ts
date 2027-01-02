import { getMergedSetting } from "@/lib/integration-secrets";
import type { HomeAssistantSettings, HAEntityState } from "@/types/home-assistant";

export async function fetchHomeAssistantStates(familyId: string): Promise<HAEntityState[]> {
  const settings = await getMergedSetting<HomeAssistantSettings>(familyId, "home_assistant");
  if (!settings?.url || !settings.access_token) throw new Error("home_assistant_not_configured");
  const base = settings.url.replace(/\/+$/, "");
  const response = await fetch(`${base}/api/states`, {
    headers: { Authorization: `Bearer ${settings.access_token}`, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(response.status === 401 ? "home_assistant_unauthorized" : "home_assistant_unavailable");
  const states = await response.json();
  if (!Array.isArray(states)) throw new Error("home_assistant_invalid_response");
  return states as HAEntityState[];
}

export function stateMap(states: HAEntityState[]) {
  return new Map(states.map((state) => [state.entity_id, state]));
}
