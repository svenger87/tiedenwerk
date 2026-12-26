"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { CalendarDays, Loader2, Check, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { WizardHeading } from "@/components/setup/wizard-heading";
import { WizardProgress } from "@/components/setup/wizard-progress";
import { WizardStepFooter } from "@/components/setup/wizard-step-footer";
import { useCreateIcsCalendar, useGoogleConfigured } from "@/hooks";
import { GoogleClientCard } from "@/components/settings/install-key-cards";
import { icsTestReasonKey } from "@/lib/ics-failure";

interface TestResult {
  ok: boolean;
  eventCount?: number;
  error?: string;
  reason?: string;
}

const DEFAULT_COLOR = "#3b82f6";

export default function SetupCalendarPage() {
  const t = useTranslations("setup.calendar");
  const tReasons = useTranslations("settings.ics.testReasons");
  const createIcs = useCreateIcsCalendar();
  // Without a Google client nothing can connect: the same fields as Settings
  // → Google Calendar, here (RFC-024 §8, step 4). Skippable like the rest.
  const { data: googleConfigured } = useGoogleConfigured();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  const revision = useRef(0);
  const invalidateTest = () => {
    revision.current += 1;
    setTestResult(null);
  };

  const handleTest = async () => {
    const started = revision.current;
    if (!url.trim()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/calendar/test-ics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });
      const data = (await res.json()) as TestResult;
      if (!data.ok) console.warn("ICS feed test failed:", data.error);
      if (started === revision.current) setTestResult(data);
    } catch (err) {
      console.error("ICS feed test failed", err);
      if (started === revision.current) setTestResult({ ok: false });
    } finally {
      setTesting(false);
    }
  };

  const handleNext = async () => {
    // Nothing entered → behave like Skip; the footer navigates forward.
    if (!url.trim()) return;
    try {
      await createIcs.mutateAsync({
        name: name.trim() || t("defaultName"),
        color: DEFAULT_COLOR,
        ics_url: url.trim(),
        person_id: null,
        is_holidays: false,
        is_waste_collection: false,
      });
    } catch (err) {
      console.error("setup/calendar: save failed:", err);
      toast.error(t("saveError"));
      // Re-throw so the footer keeps the user on this step to retry.
      throw err;
    }
  };

  return (
    <>
      <WizardProgress current="calendar" />
      <Card><CardContent className="p-4 sm:p-6 md:p-8">
        <WizardHeading icon={CalendarDays} title={t("title")} description={t("description")} />

        {googleConfigured === false && <GoogleClientCard id="setup-google-client" />}

        {/* Google Calendar — OAuth connect lives in settings */}
        <div className="rounded-2xl border border-border bg-secondary/25 p-4 my-5 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1">
            <p className="font-medium text-sm">{t("googleTitle")}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{t("googleBody")}</p>
          </div>
          <Button variant="outline" size="sm" asChild className="h-auto min-h-11 whitespace-normal">
            <Link href="/settings/google">{t("googleButton")}</Link>
          </Button>
        </div>

        {/* iCal feed — added in-wizard */}
        <p className="text-sm font-medium mb-3">{t("icsTitle")}</p>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="setup-cal-name">{t("nameLabel")}</Label>
            <Input
              id="setup-cal-name"
              placeholder={t("namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="setup-cal-url">{t("urlLabel")}</Label>
            <Input
              id="setup-cal-url"
              inputMode="url"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={t("urlPlaceholder")}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                invalidateTest();
              }}
            />
            <p className="text-xs text-muted-foreground">{t("urlHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleTest}
              disabled={!url.trim() || testing}
              className="h-auto min-h-11 w-full whitespace-normal sm:w-auto sm:self-start"
            >
              {testing ? (
                <>
                  <Loader2 className="size-4 mr-2 animate-spin" />
                  {t("testingLabel")}
                </>
              ) : (
                t("testButton")
              )}
            </Button>
            {testResult && (
              <span
                role="status"
                className={`text-sm flex items-center gap-2 [overflow-wrap:anywhere] ${
                  testResult.ok ? "text-success-strong" : "text-destructive"
                }`}
              >
                {testResult.ok ? (
                  <Check className="size-4" />
                ) : (
                  <AlertCircle className="size-4" />
                )}
                {testResult.ok
                  ? testResult.eventCount === 0
                    ? t("testNoEvents")
                    : t("testSuccess", { count: testResult.eventCount ?? 0 })
                  : t("testFailed", { error: tReasons(icsTestReasonKey(testResult.reason)) })}
              </span>
            )}
          </div>
        </div>
      </CardContent></Card>

      <WizardStepFooter
        step="calendar"
        onNextClick={handleNext}
        disabled={createIcs.isPending}
      />
    </>
  );
}
