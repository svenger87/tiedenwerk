import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";

export default function EnergyLayout({ children }: { children: ReactNode }) {
  return <MessageScope scope="energy">{children}</MessageScope>;
}
