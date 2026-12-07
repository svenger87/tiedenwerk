"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ImageIcon,
  Loader2,
  Lock,
  LockOpen,
  Play,
  Square,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { NO_READING, type EntityAction } from "@/hooks/use-entity-action";
import { isRestingUnknown, isSecretText, restingUnknownCopyKey } from "@/lib/ha-entity-display";
import { COVER_FEATURE, supportsFeature } from "@/lib/ha-features";
import {
  TONE_TOKEN,
  domainOf,
  iconFor,
  mainValue,
  stateWord,
  tileControl,
  toneFor,
  type EntityLike,
  type Tone,
} from "@/lib/ha/domains";
import type { HAEntity } from "@/types/home-assistant";

/** How long the run button shows its tick after Home Assistant took the call. */
export const RUN_DONE_MS = 2_000;
/** How long a script or scene tile stays armed after its first tap, waiting for the second. */
export const RUN_ARM_MS = 3_000;

export type TileSize = "regular" | "compact";

/**
 * Is there a reading we can act against?
 *
 * `undefined` (the entity is not in the poll at all) and every member of
 * `NO_READING` mean the same thing: Home Assistant is not telling us what
 * this device is doing. A control offered in that state is a trap. The
 * service call still returns 200 — Home Assistant accepts a call for an
 * entity it cannot reach — so nothing throws, nothing reverts, and the
 * optimistic guess sits on the tile for its full timeout. A wall panel that
 * says "Locked" for twenty seconds about a door whose lock has a dead
 * battery, then silently flips back, is exactly the lie worse than a slow
 * update.
 *
 * One function for every control on the tile: the repeated predicate is how
 * the lock and cover controls once came to be missing half of it while the
 * toggle beside them had it.
 *
 * RFC-008 R1: the domains whose resting state is legitimately `unknown` are
 * exempt, and the list of them is shared with the detail sheet's own gate —
 * see {@link isRestingUnknown}. `unavailable` is exempt from nothing.
 */
function hasReading(domain: string, state: string | undefined): boolean {
  if (isRestingUnknown(domain, state)) return true;
  return state !== undefined && !NO_READING.has(state);
}

/** The tile's frame and paddings, per size. Kept in one place so both tiles match. */
const FRAME = {
  regular: { pad: "p-4", gap: "gap-3", circle: "size-10", icon: "size-5", name: "text-base", line: "text-sm" },
  compact: { pad: "p-3", gap: "gap-2.5", circle: "size-8", icon: "size-4", name: "text-sm", line: "text-xs" },
} as const;

/** A tone colour at low alpha: the circle behind the icon. */
const tint = (tone: Tone) => `color-mix(in srgb, ${TONE_TOKEN[tone]} 14%, transparent)`;

function IconCircle({ icon: Icon, tone, size }: { icon: LucideIcon; tone: Tone; size: TileSize }) {
  return (
    <span
      data-tile-icon
      className={`flex ${FRAME[size].circle} shrink-0 items-center justify-center rounded-full`}
      style={{ backgroundColor: tint(tone), color: TONE_TOKEN[tone] }}
    >
      <Icon className={FRAME[size].icon} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

function Photo({ src, size }: { src: string; size: TileSize }) {
  return (
    <span className={`relative ${FRAME[size].circle} shrink-0 overflow-hidden rounded-xl bg-muted`}>
      <img src={src} alt="" className="size-full object-cover" />
    </span>
  );
}

/**
 * The shell every tile shares: the card, and — when the tile opens something —
 * one button under the whole of it.
 *
 * The open button is a *sibling* of the controls, laid under them, not a
 * parent: a `<button>` inside a `<button>` is invalid HTML and the inner one
 * stops working in some engines, which is how "the light switch does nothing
 * on the wall panel" gets reported. The content above it ignores the pointer,
 * so a tap anywhere on the tile lands on the open button — except on a
 * control, which takes its own taps.
 */
function TileFrame({
  tone,
  size,
  label,
  onOpen,
  busy,
  children,
}: {
  tone: Tone;
  size: TileSize;
  label: string;
  onOpen?: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-tile
      data-tone={tone}
      data-size={size}
      aria-busy={busy || undefined}
      className="relative flex flex-col rounded-2xl border border-border bg-card text-card-foreground elev-sm"
    >
      {onOpen && (
        <button
          type="button"
          data-tile-open
          onClick={onOpen}
          aria-label={label}
          className="absolute inset-0 rounded-2xl transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      )}
      {children}
    </div>
  );
}

/** Keeps a control's taps to itself, so the tile under it never opens. */
const own = (e: MouseEvent) => e.stopPropagation();

export interface EntityTileProps {
  entityId: string;
  /** The poll's reading, or undefined when the poll does not carry this entity. */
  entity: HAEntity | undefined;
  /** What `useEntityAction.displayState` says: the guess, the reading, or undefined for none. */
  displayState: string | undefined;
  name: string;
  imageUrl?: string | null;
  size: TileSize;
  /** Home Assistant has not answered yet: no reading, but not "Not reachable" either. */
  loading: boolean;
  onOpen(): void;
  run: EntityAction["run"];
  /** Home Assistant cannot be driven right now (not configured, poll failing). */
  disabled?: boolean;
  /** The run button arms on a first tap and runs on a second (the household's setting). */
  runTapTwice?: boolean;
}

/**
 * One tile for every device: an icon in a tone-tinted circle (or the
 * household's photo), the name, the state word or main value in the tone's
 * colour, and the control the domain table names.
 *
 * Everything it says comes from `lib/ha/domains.ts`, so the room screen and
 * the detail sheet describe a device the same way; every tap goes through the
 * page's `useEntityAction` runner — the optimism, the failure toast and the
 * §6 confirmation are not this tile's to reinvent.
 */
export function EntityTile({
  entityId,
  entity,
  displayState,
  name,
  imageUrl,
  size,
  loading,
  onOpen,
  run,
  disabled = false,
  runTapTwice = true,
}: EntityTileProps) {
  const t = useTranslations("homeAutomation");
  const tState = useTranslations("homeAutomation.entityState");
  const tDetail = useTranslations("homeAutomation.entityDetail");
  const intlLocale = useIntlLocale();
  const domain = domainOf(entityId);

  /*
    The entity as this tile shows it: the guess a tap has just made in front
    of the poll. With no reading at all it reads as `unavailable`, which is what
    tones it "unknown" — never as off.
  */
  const shown: EntityLike = {
    entity_id: entityId,
    state: displayState ?? entity?.state ?? "unavailable",
    attributes: entity?.attributes,
    last_changed: entity?.last_changed,
  };
  const tone = loading ? "unknown" : toneFor(shown);
  const control = tileControl(shown);
  /**
   * Every control on this tile is gated on the same thing: Home Assistant is
   * reachable *and* is currently reporting a state for this device.
   */
  const canDrive = !disabled && hasReading(domain, displayState);

  const line = ((): { text: string; value: boolean } => {
    if (displayState === undefined) {
      /*
        RFC-008 R1, on the tile as well as in the sheet. A scene after a Home
        Assistant restart is not "Not reachable" but "nobody has run it yet";
        the sheet one tap away says so, and the tile must agree. `entity`
        undefined means the poll does not carry it at all, which really is out
        of reach; `isRestingUnknown` also refuses `unavailable`.
      */
      if (entity && isRestingUnknown(domain, entity.state)) {
        return { text: tDetail(restingUnknownCopyKey(domain)), value: false };
      }
      return { text: t("unavailable"), value: false };
    }
    // RFC-008 §4.2: a password-mode text is never printed, on the tile as in the sheet.
    if (isSecretText(domain, entity?.attributes)) return { text: tDetail("hiddenValue"), value: false };
    const word = stateWord(shown);
    let said: string | null = null;
    if (word) {
      // "18:42" today, with the date otherwise — the sheet's own rule.
      const clock = word.time?.toLocaleTimeString(intlLocale, { hour: "numeric", minute: "2-digit" });
      const time = !word.time
        ? ""
        : word.time.toDateString() === new Date().toDateString()
          ? clock!
          : `${word.time.toLocaleDateString(intlLocale)} ${clock}`;
      said = t(word.key, { time, count: word.count ?? 0 });
    } else if (displayState === "on") said = tState("on");
    else if (displayState === "off") said = tState("off");
    const value = mainValue(shown, intlLocale);
    const parts = [said, value].filter((p): p is string => !!p);
    if (parts.length > 0) return { text: parts.join(" · "), value: true };
    const unit = entity?.attributes?.unit_of_measurement;
    return { text: unit ? `${displayState} ${unit}` : displayState, value: true };
  })();

  /*
    The run button answers on the button itself, at once: a spinner while the
    call is on its way, a tick for a moment once Home Assistant has it, and back
    to ready. A refused call goes back to ready (the runner's toast says why).
    Unless the household turned it off, a first tap only arms it ("Tap again")
    for RUN_ARM_MS, so a stray tap on a wall display can't open a gate.
  */
  const [runPhase, setRunPhase] = useState<"idle" | "armed" | "sending" | "done">("idle");
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (doneTimer.current) clearTimeout(doneTimer.current);
  }, []);
  const runNow = async () => {
    if (runPhase === "sending") return;
    setRunPhase("sending");
    const fired = await run(entityId, null, { domain, service: "turn_on", entity_id: entityId }, name);
    if (doneTimer.current) clearTimeout(doneTimer.current);
    if (!fired) {
      setRunPhase("idle");
      return;
    }
    setRunPhase("done");
    doneTimer.current = setTimeout(() => setRunPhase("idle"), RUN_DONE_MS);
  };
  const tapRun = () => {
    if (runPhase === "sending") return;
    if (doneTimer.current) clearTimeout(doneTimer.current);
    if (runTapTwice && runPhase !== "armed") {
      setRunPhase("armed");
      doneTimer.current = setTimeout(() => setRunPhase("idle"), RUN_ARM_MS);
      return;
    }
    void runNow();
  };

  /*
    Every control states the service it calls, because that descriptor is what
    the §6 lookup reads; `unlock` is one §6 names, so the runner asks first.
  */
  const send = (expected: string | null, service: string, serviceDomain = domain) =>
    void run(entityId, expected, { domain: serviceDomain, service, entity_id: entityId }, name);

  const actionButton = (label: string, icon: ReactNode, onClick: () => void, grow: boolean) => (
    <Button
      key={label}
      variant="outline"
      // In a row of three a button shares the tile's width: it may shrink, and
      // keeps its 44 px height.
      className={`min-h-11 ${grow ? "min-w-0 flex-1 px-2" : ""}`}
      disabled={!canDrive}
      onClick={onClick}
    >
      {icon}
      {label}
    </Button>
  );
  const iconCls = "mr-1.5 size-4";

  let inline: ReactNode = null;
  let below: ReactNode = null;

  if (control === "toggle") {
    inline = (
      <label className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
        <Switch
          checked={displayState === "on"}
          disabled={!canDrive}
          onCheckedChange={() =>
            send(displayState === "on" ? "off" : "on", displayState === "on" ? "turn_off" : "turn_on")
          }
          aria-label={name}
        />
      </label>
    );
  } else if (control === "run") {
    inline = (
      <Button
        variant={runPhase === "armed" ? "default" : "outline"}
        className="min-h-11"
        disabled={!canDrive || runPhase === "sending"}
        aria-busy={runPhase === "sending"}
        onClick={tapRun}
      >
        {runPhase === "sending" ? (
          <Loader2 className={`${iconCls} animate-spin`} aria-hidden="true" />
        ) : runPhase === "done" ? (
          <Check className={iconCls} aria-hidden="true" />
        ) : (
          <Play className={iconCls} aria-hidden="true" />
        )}
        {runPhase === "armed" ? t("tapAgain") : t("entityDetail.activateButton")}
      </Button>
    );
  } else if (control === "lock") {
    // The one action the state calls for; both while it is in no plain state (jammed, no reading).
    const offerLock = displayState !== "locked" && displayState !== "locking";
    const offerUnlock = displayState !== "unlocked" && displayState !== "unlocking" && displayState !== "open";
    const lockBtn = actionButton(t("lock"), <Lock className={iconCls} aria-hidden="true" />, () => send("locked", "lock"), offerUnlock);
    const unlockBtn = actionButton(
      t("unlock"),
      <LockOpen className={iconCls} aria-hidden="true" />,
      () => send("unlocked", "unlock"),
      offerLock,
    );
    if (offerLock && offerUnlock) below = [lockBtn, unlockBtn];
    else inline = offerLock ? lockBtn : unlockBtn;
  } else if (control === "cover") {
    const attrs = entity?.attributes;
    const buttons: ReactNode[] = [];
    if (supportsFeature(attrs, COVER_FEATURE.OPEN)) {
      buttons.push(actionButton(t("open"), <ArrowUp className={iconCls} aria-hidden="true" />, () => send("open", "open_cover"), true));
    }
    if (supportsFeature(attrs, COVER_FEATURE.STOP)) {
      buttons.push(
        actionButton(
          t("entityDetail.stopButton"),
          <Square className={iconCls} aria-hidden="true" />,
          () => send(null, "stop_cover"),
          true,
        ),
      );
    }
    if (supportsFeature(attrs, COVER_FEATURE.CLOSE)) {
      buttons.push(actionButton(t("close"), <ArrowDown className={iconCls} aria-hidden="true" />, () => send("closed", "close_cover"), true));
    }
    below = buttons;
  }
  // climate, media, press, number and select: the sheet has them; the tile gains them next.

  const f = FRAME[size];
  const Icon = iconFor(shown);

  return (
    <TileFrame tone={tone} size={size} label={name} onOpen={onOpen} busy={loading}>
      <div className={`pointer-events-none relative flex items-center ${f.gap} ${f.pad}`}>
        {imageUrl ? <Photo src={imageUrl} size={size} /> : <IconCircle icon={Icon} tone={tone} size={size} />}
        <div className="min-w-0 flex-1">
          <p className={`truncate font-medium ${f.name}`}>{name}</p>
          {loading ? (
            <Skeleton className="mt-1 h-3 w-16 rounded" />
          ) : (
            <p
              className={`truncate font-medium ${f.line} ${line.value ? "" : "italic"}`}
              style={{ color: TONE_TOKEN[tone] }}
            >
              {line.text}
            </p>
          )}
        </div>
        {inline && (
          <div className="pointer-events-auto shrink-0" onClick={own}>
            {inline}
          </div>
        )}
      </div>
      {below && (
        <div
          className={`pointer-events-auto relative flex items-center gap-2 ${size === "compact" ? "px-3 pb-3" : "px-4 pb-4"}`}
          onClick={own}
        >
          {below}
        </div>
      )}
    </TileFrame>
  );
}

/**
 * A catalogue row with no entity behind it — a bike, a lawnmower. It gets its
 * picture and its name and no invented state, rather than being filtered out
 * or called "unavailable"; there is nothing to open, so nothing to press.
 */
export function PlainTile({ name, imageUrl, size }: { name: string; imageUrl?: string | null; size: TileSize }) {
  const f = FRAME[size];
  return (
    <TileFrame tone="idle" size={size} label={name}>
      <div className={`relative flex items-center ${f.gap} ${f.pad}`}>
        {imageUrl ? (
          <Photo src={imageUrl} size={size} />
        ) : (
          <span className={`flex ${f.circle} shrink-0 items-center justify-center rounded-full bg-muted`}>
            <ImageIcon className={`${f.icon} text-muted-foreground/60`} strokeWidth={1.75} aria-hidden="true" />
          </span>
        )}
        <p className={`min-w-0 flex-1 truncate font-medium ${f.name}`}>{name}</p>
      </div>
    </TileFrame>
  );
}

/**
 * A value that is not a Home Assistant entity — an energy figure, a car's
 * status row — in the same frame and tone as the device tiles beside it.
 */
export function ValueTile({
  icon,
  label,
  value,
  tone,
  size,
  onOpen,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  tone: Tone;
  size: TileSize;
  onOpen?(): void;
}) {
  const f = FRAME[size];
  return (
    <TileFrame tone={tone} size={size} label={label} onOpen={onOpen}>
      <div className={`pointer-events-none relative flex items-center ${f.gap} ${f.pad}`}>
        <IconCircle icon={icon} tone={tone} size={size} />
        <div className="min-w-0 flex-1">
          <p className={`truncate font-medium ${f.name}`}>{label}</p>
          <p className={`truncate font-medium ${f.line}`} style={{ color: TONE_TOKEN[tone] }}>
            {value}
          </p>
        </div>
      </div>
    </TileFrame>
  );
}
