import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * A settings row is saved whole: the page takes the value it read, changes one
 * thing and sends all of it back. If the read failed or has not finished, what
 * the page holds is a default, and saving it replaces everything the family
 * had. So no settings value is written unless it has been read.
 */

/** A save refused because the saved value was never read. The app says so in a toast (app-query-client.ts). */
export class SettingNotReadError extends Error {
  constructor() {
    super("the saved setting has not been read, so it was not overwritten");
    this.name = "SettingNotReadError";
  }
}

/**
 * Throws when a query for `queryKey` exists but has never succeeded, and asks
 * for the value again so that the next try can work. A failed refetch keeps
 * the value read before, which counts as read. Without a query nothing on the
 * screen shows the setting, so no default can pass for it.
 */
export function requireSettingRead(queryClient: QueryClient, queryKey: QueryKey): void {
  const state = queryClient.getQueryState(queryKey);
  if (!state || state.data !== undefined) return;
  void queryClient.refetchQueries({ queryKey, exact: true });
  throw new SettingNotReadError();
}
