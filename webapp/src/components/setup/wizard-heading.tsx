"use client";

import type { LucideIcon } from "lucide-react";
import { usePageTitle } from "@/hooks/use-page-title";

export function WizardHeading({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
}) {
  usePageTitle(title);
  return (
    <header className="mb-5 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary">
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <h1 className="font-display text-xl font-medium leading-tight tracking-tight sm:text-2xl">{title}</h1>
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
    </header>
  );
}
