import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";
import { SettingsShell } from "./settings-shell";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <MessageScope scope="settings">
      <SettingsShell>{children}</SettingsShell>
    </MessageScope>
  );
}
