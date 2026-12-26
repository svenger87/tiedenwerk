import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";

export default function CamerasLayout({ children }: { children: ReactNode }) {
  return <MessageScope scope="cameras">{children}</MessageScope>;
}
