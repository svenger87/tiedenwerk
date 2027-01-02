"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EmailPreferenceColumn } from "@/lib/email/preferences";
import { useFamilyStore } from "@/stores/family-store";

/**
 * The address and mail choices of the person this device belongs to, and the
 * family's mail server, through /api/notifications/email-settings. A failure
 * is thrown as the route's own name for it ("smtp_login_refused"); the page
 * says it in words. The password goes up and never comes back.
 */
export type EmailPerson = { id: string; name: string; email: string | null; email_notifications_enabled: boolean }
  & Record<EmailPreferenceColumn, boolean>;

export interface MailServerSettings {
  configured: boolean;
  /** Settings is locked: where the server is and who signs in are left out. */
  locked: boolean;
  host: string;
  port: number;
  username: string;
  fromAddress: string;
  fromName: string;
}

export interface EmailSettingsAnswer {
  /** null: this device belongs to nobody. */
  person: EmailPerson | null;
  smtp: MailServerSettings;
}

export type EmailPersonChange = Partial<Omit<EmailPerson, "id" | "name">>;
export type MailServerChange = Pick<MailServerSettings, "host" | "username" | "fromAddress" | "fromName"> & { port: number; password: string };

async function call<T = EmailSettingsAnswer>(method: string, body?: unknown): Promise<T> {
  const response = await fetch("/api/notifications/email-settings", {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!response.ok) {
    const answer = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(answer?.error ?? `HTTP ${response.status}`);
  }
  return response.json();
}

const useKey = () => {
  const { family, device } = useFamilyStore();
  return ["email-settings", family?.id, device?.id];
};

export function useEmailSettings() {
  const { family } = useFamilyStore();
  return useQuery({
    queryKey: useKey(),
    queryFn: () => call("GET"),
    enabled: !!family?.id,
    // Whether Settings is locked, and whose device this is, change elsewhere.
    refetchOnMount: "always",
  });
}

function useChange<V>(send: (value: V) => Promise<EmailSettingsAnswer>) {
  const queryClient = useQueryClient();
  const queryKey = useKey();
  return useMutation({
    mutationFn: async (value: V) => {
      // A read still on its way would put the old values back over the answer.
      await queryClient.cancelQueries({ queryKey });
      return send(value);
    },
    onSuccess: (answer) => queryClient.setQueryData(queryKey, answer),
  });
}

export const useSaveEmailPerson = () => useChange((person: EmailPersonChange) => call("PUT", { person }));
export const useSaveMailServer = () => useChange((smtp: MailServerChange) => call("PUT", { smtp }));
export const useRemoveMailServer = () => useChange<void>(() => call("DELETE"));
export const useSendTestMail = () =>
  useMutation({ mutationFn: (to: string) => call<{ sent: boolean }>("POST", { to }) });
