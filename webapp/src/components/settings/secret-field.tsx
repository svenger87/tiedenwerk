"use client";

import { useState } from "react";
import { Eye, EyeOff, type LucideIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  icon?: LucideIcon;
  placeholder?: string;
  hint?: string;
  showLabel: string; // aria-label for reveal
  hideLabel: string; // aria-label for conceal
  autoComplete?: string;
  inputClassName?: string;
}

// Shared eye-toggle input used by the HA, Immich, Unsplash and Bring
// connect dialogs — keep classes in sync if this ever needs to change so
// all four stay visually identical.
export function SecretField({
  id,
  label,
  value,
  onChange,
  icon: Icon,
  placeholder,
  hint,
  showLabel,
  hideLabel,
  autoComplete = "off",
  inputClassName,
}: SecretFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>
        {Icon && <Icon className="size-4 inline mr-2" />}
        {label}
      </Label>
      <div className="relative">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          className={cn("pr-10", inputClassName)}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="hit-44 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          aria-label={visible ? hideLabel : showLabel}
        >
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
