import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";

export default function OauthLayout({ children }: { children: ReactNode }) {
  return <MessageScope scope="oauth">{children}</MessageScope>;
}
