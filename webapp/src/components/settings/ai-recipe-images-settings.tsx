"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff, Loader2, Save, Sparkles, Wifi } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

type ConfigState = { configured: boolean; accountId: string; tokenConfigured: boolean };

export function AiRecipeImagesSettings() {
  const t = useTranslations("settings.plugins.aiImages");
  const [accountId, setAccountId] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [tokenConfigured, setTokenConfigured] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/plugins/ai-recipe-images/settings", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json() as ConfigState;
      setAccountId(data.accountId ?? "");
      setConfigured(data.configured === true);
      setTokenConfigured(data.tokenConfigured === true);
    } catch { toast.error(t("loadFailed")); }
    finally { setLoading(false); }
  }, [t]);
  useEffect(() => { void refresh(); }, [refresh]);

  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch("/api/plugins/ai-recipe-images/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId, apiToken }),
      });
      if (!response.ok) throw new Error();
      setApiToken(""); setConfigured(true); setTokenConfigured(true);
      toast.success(t("saved"));
    } catch { toast.error(t("saveFailed")); }
    finally { setSaving(false); }
  };

  const test = async () => {
    setTesting(true);
    try {
      const response = await fetch("/api/plugins/ai-recipe-images/settings", { method: "POST" });
      if (!response.ok) throw new Error();
      toast.success(t("testSuccess"));
    } catch { toast.error(t("testFailed")); }
    finally { setTesting(false); }
  };

  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-center gap-2">
        <Sparkles className="size-5 text-muted-foreground" />
        <h3 className="font-medium">{t("title")}</h3>
        <div className="ml-auto">{configured ? <Badge variant="secondary">{t("configured")}</Badge> : <Badge variant="outline">{t("notConfigured")}</Badge>}</div>
      </div>
      <p className="text-sm text-muted-foreground">{t("description")}</p>
      <div className="space-y-2">
        <Label htmlFor="cf-account-id">{t("accountId")}</Label>
        <Input id="cf-account-id" autoComplete="off" value={accountId} onChange={(event) => setAccountId(event.target.value)} placeholder={t("accountIdPlaceholder")} disabled={loading} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="cf-api-token">{t("apiToken")}</Label>
        <div className="flex gap-2">
          <Input id="cf-api-token" autoComplete="new-password" type={showToken ? "text" : "password"} value={apiToken} onChange={(event) => setApiToken(event.target.value)} placeholder={tokenConfigured ? t("tokenKeepPlaceholder") : t("tokenPlaceholder")} disabled={loading} />
          <Button type="button" variant="outline" size="icon" aria-label={showToken ? t("hideToken") : t("showToken")} onClick={() => setShowToken((value) => !value)}><span className="sr-only">{showToken ? t("hideToken") : t("showToken")}</span>{showToken ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</Button>
        </div>
        <p className="text-xs text-muted-foreground">{tokenConfigured ? t("tokenStored") : t("tokenHelp")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={save} disabled={loading || saving || !accountId.trim() || (!apiToken.trim() && !tokenConfigured)}>
          {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Save className="mr-2 size-4" />}{t("save")}
        </Button>
        <Button type="button" variant="outline" onClick={test} disabled={loading || testing || !configured}>
          {testing ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Wifi className="mr-2 size-4" />}{t("test")}
        </Button>
        {configured && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><CheckCircle2 className="size-4" />{t("serverSide")}</span>}
      </div>
    </Card>
  );
}
