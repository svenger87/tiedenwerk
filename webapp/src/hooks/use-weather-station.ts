"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isPinRequired, relockSettings } from "@/lib/pin-session";
import { useFamilyStore } from "@/stores/family-store";
import type { StationInput } from "@/lib/weather-station/config";
import type { HaStationEntities } from "@/lib/weather-station/drivers/home-assistant";
import type { StationRefusal, StationSettings } from "@/lib/weather-station/settings-answer";
import { useWeatherUnits } from "./use-weather";

/** The family's weather station in Settings (/api/weather/station), behind the settings PIN. */

const KEY = "weather-station";

/** `reason` is the server's word for what is wrong; "failed" when it gave none. */
export class StationRefused extends Error {
  constructor(public readonly reason: StationRefusal | "pin_required" | "failed") {
    super(reason);
  }
}

async function ask<T>(path: string, method = "GET", body?: StationInput): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (response.ok) return (await response.json()) as T;
  if (await isPinRequired(response)) {
    // PinGuard puts the PIN screen back up; the caller says nothing of its own.
    relockSettings();
    throw new StationRefused("pin_required");
  }
  const answer = (await response.json().catch(() => null)) as { error?: StationRefusal } | null;
  throw new StationRefused(response.status === 400 && answer?.error ? answer.error : "failed");
}

/** Asking again changes nothing about a refusal. */
const retry = (failures: number, error: Error) => !(error instanceof StationRefused && error.reason !== "failed") && failures < 2;

export function useWeatherStation() {
  const family = useFamilyStore((s) => s.family);
  const { system, isLoading } = useWeatherUnits();
  return useQuery({
    queryKey: [KEY, family?.id, system],
    queryFn: () => ask<StationSettings>(`/api/weather/station?units=${system}`),
    enabled: !!family?.id && !isLoading,
    retry,
  });
}

/** The Home Assistant sensors to choose from; asked only while the choice is open. */
export function useStationEntities(enabled: boolean) {
  const family = useFamilyStore((s) => s.family);
  return useQuery({
    queryKey: [KEY, family?.id, "entities"],
    queryFn: () => ask<HaStationEntities>("/api/weather/station/entities"),
    enabled: enabled && !!family?.id,
    retry,
  });
}

/** Saves the station, or removes it with null. */
export function useSaveWeatherStation() {
  const queryClient = useQueryClient();
  const family = useFamilyStore((s) => s.family);
  const { system } = useWeatherUnits();
  return useMutation({
    mutationFn: (station: StationInput | null) =>
      ask<StationSettings>(`/api/weather/station?units=${system}`, station ? "PUT" : "DELETE", station ?? undefined),
    onSuccess: (answer) => {
      queryClient.setQueryData([KEY, family?.id, system], answer);
      void queryClient.invalidateQueries({ queryKey: ["weather"] });
    },
  });
}
