"use client";

import { Activity, DoorOpen, Lightbulb, Thermometer, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { EntityAction } from "@/hooks/use-entity-action";
import { TONE_TOKEN, type Tone } from "@/lib/ha/domains";
import { roomSummary } from "@/lib/ha/room-summary";
import type { HAEntity } from "@/types/home-assistant";

/** One calm fact in a room's heading: an icon and a few words in the tile tone. */
function Chip({ icon: Icon, tone, children }: { icon: LucideIcon; tone: Tone; children: string }) {
  return (
    <span
      data-tone={tone}
      className="inline-flex items-center gap-1 text-sm font-medium"
      style={{ color: TONE_TOKEN[tone] }}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * The room heading's right-hand side: what is on and open, and "All off".
 *
 * `entities` are the room's entities as the tiles show them, guesses
 * included — so the moment "All off" is pressed the lamps chip goes with the
 * lamps, rather than a poll later. The tones are the tiles' own: on and open
 * are "active", like the tile of the thing that is on or open; the
 * temperature is a reading, not a state, and stays "idle".
 *
 * "All off" is one service call for the lamps that are on, through
 * `runMany`, which flips every one of their tiles at once and drops all of
 * the guesses again if Home Assistant refuses.
 */
export function RoomStatus({
  entities,
  intlLocale,
  roomName,
  runMany,
  disabled,
}: {
  entities: readonly HAEntity[];
  intlLocale: string;
  roomName: string;
  runMany: EntityAction["runMany"];
  /** Home Assistant cannot be driven right now; the facts stay, the button does not. */
  disabled?: boolean;
}) {
  const t = useTranslations("homeAutomation.room");
  const { lightsOn, temperature, openCount, motion } = roomSummary(entities, intlLocale);
  const showAllOff = lightsOn.length > 0 && !disabled;
  if (lightsOn.length === 0 && temperature === null && openCount === 0 && !motion) return null;

  /*
    `contents`: the chips and the button are items of the heading row itself,
    so they can be ordered apart. Where everything fits it reads name, chips,
    "All off"; on a phone the button moves up beside the name (`order`) and the
    chips take a line of their own (`basis-full`) — the button stays a
    fingertip wide and in reach rather than wrapping off under the chips.
  */
  return (
    <div data-room-status className="contents">
      <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-4 gap-y-1 sm:order-none sm:basis-0 sm:flex-1">
        {lightsOn.length > 0 && (
          <Chip icon={Lightbulb} tone="active">
            {t("lightsOn", { count: lightsOn.length })}
          </Chip>
        )}
        {temperature !== null && (
          <Chip icon={Thermometer} tone="idle">
            {temperature}
          </Chip>
        )}
        {openCount > 0 && (
          <Chip icon={DoorOpen} tone="active">
            {t("open", { count: openCount })}
          </Chip>
        )}
        {motion && (
          <Chip icon={Activity} tone="active">
            {t("motion")}
          </Chip>
        )}
      </div>
      {showAllOff && (
        <Button
          variant="outline"
          className="ml-auto min-h-11 shrink-0"
          aria-label={t("allOffLabel", { room: roomName })}
          onClick={() =>
            void runMany(
              lightsOn,
              "off",
              { domain: "light", service: "turn_off", entity_id: lightsOn },
              roomName
            )
          }
        >
          {t("allOff")}
        </Button>
      )}
    </div>
  );
}
