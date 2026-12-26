import type { ReactNode } from "react";
import { MessageScope } from "@/i18n/message-scope";

export default function PhotosLayout({ children }: { children: ReactNode }) {
  return <MessageScope scope="photos">{children}</MessageScope>;
}
