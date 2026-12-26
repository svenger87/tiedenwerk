import type { ReactNode } from "react";
import { getMessages } from "next-intl/server";
import { scopeMessages, type MessageScopeName } from "./message-scopes";
import { MoreMessages } from "./more-messages";

/** For a layout: the translations its pages need beyond the root layout's (message-scopes.ts). */
export async function MessageScope({ scope, children }: { scope: MessageScopeName; children: ReactNode }) {
  return <MoreMessages messages={scopeMessages(await getMessages(), scope)}>{children}</MoreMessages>;
}
