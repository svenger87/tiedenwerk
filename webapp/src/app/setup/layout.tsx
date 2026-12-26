import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";
import { SetupShell } from "./setup-shell";

export default function SetupLayout({ children }: { children: ReactNode }) {
  return (
    <MessageScope scope="setup">
      <SetupShell>{children}</SetupShell>
    </MessageScope>
  );
}
