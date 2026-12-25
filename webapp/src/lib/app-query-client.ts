import { MutationCache, QueryClient, type MutationOptions } from "@tanstack/react-query";
import { isSettingsPath } from "@/lib/pin-session";
import { SettingNotReadError } from "@/lib/setting-read";

/**
 * The app's query client. Two rules for saving, kept here so that every page
 * has them:
 *
 * - A save refused because the setting was never read (lib/setting-read.ts)
 *   says why, whatever the page itself does with the error.
 * - In Settings a save made offline fails at once. React Query would hold it
 *   until the network returns: the form sits on "Saving…" with no message and
 *   the change goes out later, possibly after the person gave up on it.
 *   Elsewhere that default stays.
 */
export class AppQueryClient extends QueryClient {
  constructor(onSettingNotRead: () => void) {
    super({
      mutationCache: new MutationCache({
        onError: (error) => {
          if (error instanceof SettingNotReadError) onSettingNotRead();
        },
      }),
      defaultOptions: {
        queries: {
          staleTime: 60 * 1000, // 1 minute
          gcTime: 5 * 60 * 1000, // Garbage collect after 5 min
          refetchOnWindowFocus: true,
        },
      },
    });
  }

  override defaultMutationOptions<T extends MutationOptions<any, any, any, any>>(options?: T): T {
    const defaulted = super.defaultMutationOptions(options);
    if (defaulted.networkMode !== undefined) return defaulted;
    if (typeof window === "undefined" || !isSettingsPath(window.location.pathname)) return defaulted;
    return { ...defaulted, networkMode: "always" };
  }
}
