import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";

export default function GamesLayout({ children }: { children: ReactNode }) {
  return <MessageScope scope="games">{children}</MessageScope>;
}
