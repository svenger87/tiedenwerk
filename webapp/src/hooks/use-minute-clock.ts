"use client";

import { useSyncExternalStore } from "react";
import { currentMinute, subscribeMinuteClock } from "@/lib/minute-clock";

const serverMinute = () => 0;

/** One minute tick for the whole board. Zero during server render and hydration. */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribeMinuteClock, currentMinute, serverMinute);
}
