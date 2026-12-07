"use client";

import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { useTranslations } from "next-intl";
import {
  Home,
  Settings,
  RefreshCw,
  WifiOff,
  Boxes,
  AlertTriangle,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { HaDashboardFrame } from "@/components/home-assistant/ha-dashboard-frame";
import { DEVICES_TAB, TAB_STORAGE_KEY, devicesTabLabel, embedBaseUrl, embeddedDashboards, pickTab } from "@/lib/ha-embed";
import {
  useHomeAssistantStatus,
  useHomeAssistantEntityStates,
  useKeyboardShortcuts,
  useSwipeNavigation,
} from "@/hooks";
import { useRooms } from "@/hooks/use-rooms-table";
import { useCatalogue } from "@/hooks/use-catalogue";
import { useCameras } from "@/hooks/use-cameras";
import { useIsPluginEnabled } from "@/hooks/use-enabled-plugins";
import { CameraGrid } from "@/components/camera-viewer";
import { groupCamerasByRoom } from "@/lib/camera-rooms";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { iconFor } from "@/components/home-assistant/room-icon";
import { EntityDetailSheet } from "@/components/home-assistant/entity-detail-sheet";
import { useBrowserValue } from "@/hooks/use-browser-value";
import { useEntityAction } from "@/hooks/use-entity-action";
import { EntityTile, PlainTile, RunChip } from "@/components/home-assistant/entity-tile";
import { RoomStatus } from "@/components/home-assistant/room-status";
import { FavouritesRow, ScenesRow } from "@/components/home-assistant/room-shortcuts";
import { allOffSwitchesOf, favouritesOf, scenesOf } from "@/lib/ha/room-rows";
import { useIntlLocale } from "@/hooks/use-intl-locale";
import { isHaConnected, isHaTokenRejected } from "@/lib/ha-connection";
/*
  The optimistic-settle rule now lives in `lib/home-assistant-optimism.ts`:
  the detail sheet's sliders and steppers need the same three exits the tiles
  have, and two copies of the number would drift.
*/
import { POLL_MS } from "@/lib/home-assistant-optimism";
import type { CatalogueItem, Room } from "@/types/database";
import type { CameraConfig, HAEntity } from "@/types/home-assistant";

/** The tab this display was last on (lib/ha-embed.ts); none without storage. */
function readStoredTab(): string | null {
  try {
    return window.localStorage.getItem(TAB_STORAGE_KEY);
  } catch {
    // No storage (a private window, blocked site data): the devices tab it is.
    return null;
  }
}

/** A catalogue row narrowed to one that actually has an entity behind it. */
type WithEntity = CatalogueItem & { entity_id: string };

function hasEntity(item: CatalogueItem): item is WithEntity {
  return typeof item.entity_id === "string" && item.entity_id.length > 0;
}

function domainOf(entityId: string): string {
  return entityId.split(".")[0];
}

export default function HausautomationPage() {
  useKeyboardShortcuts();
  useSwipeNavigation();
  const router = useRouter();
  const t = useTranslations("homeAutomation");

  const {
    data: settings,
    isLoading: loadingSettings,
    isError: settingsError,
    refetch: refetchSettings,
  } = useHomeAssistantStatus();
  const {
    data: rooms,
    isLoading: roomsLoading,
    isError: roomsError,
    refetch: refetchRooms,
  } = useRooms();
  const {
    data: catalogue,
    isLoading: catalogueLoading,
    isError: catalogueError,
    refetch: refetchCatalogue,
  } = useCatalogue();
  const { cameras, isLoading: camerasLoading } = useCameras();
  const camerasEnabled = useIsPluginEnabled("cameras");

  /**
   * "Configured", not "answering". The same derivation the page has always
   * used; kept because it is the only thing that distinguishes "nobody has
   * set Home Assistant up" from "it is set up and currently down", and those
   * two have different next actions for the household.
   *
   * It is false in a third case too — the settings query failed — which is
   * why `settingsError` is read separately below. Falsy here means "we cannot
   * drive anything", which is true either way; it does *not* license the page
   * to tell somebody they have not connected Home Assistant when the honest
   * answer is that we could not find out.
   */
  const isConnected = isHaConnected(settings);
  // Scripts and scenes on the tiles want a second tap unless the household switched that off.
  const runTapTwice = settings?.tile_run_tap_twice !== false;

  /**
   * Home Assistant's own dashboards, each a tab beside the devices
   * (lib/ha-embed.ts). The tab a display was on is kept in its own browser,
   * so the wall panel comes back to the dashboard it shows, and read after
   * mount because the server's render cannot know it.
   */
  const dashboards = useMemo(() => embeddedDashboards(settings), [settings]);
  const storedTab = useBrowserValue(readStoredTab, null);
  const [pickedTab, setPickedTab] = useState<string | null>(null);
  const tab = pickTab(pickedTab ?? storedTab, dashboards);
  const activeDashboard = dashboards.find((d) => d.id === tab) ?? null;
  const selectTab = (value: string) => {
    setPickedTab(value);
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, value);
    } catch {
      // As above: the choice holds until the page is reloaded.
    }
  };

  /**
   * Every entity we need a state for, deduped and stable.
   *
   * `entityIds` is part of the query key, so an array rebuilt every render
   * would refetch every render. Catalogue rows without an `entity_id` are
   * excluded deliberately: the catalogue holds things that are not smart
   * devices, and asking Home Assistant about them would be asking about
   * nothing.
   */
  const entityIds = useMemo(
    () => Array.from(new Set(catalogue.filter(hasEntity).map((i) => i.entity_id))).sort(),
    [catalogue]
  );

  const {
    data: entities = [],
    isFetching: fetchingStates,
    isPending: statesPending,
    isError: statesError,
    error: statesErrorValue,
    refetch: refetchStates,
  } = useHomeAssistantEntityStates(entityIds, isConnected, POLL_MS);

  /*
    Nothing heard yet is not "no reading". Until the first poll answers,
    `entities` is the [] default, and every tile would say "Not reachable"
    about devices that are fine. The settings come first (the poll cannot
    start without them), so their loading counts as well.
  */
  const awaitingFirstPoll = loadingSettings || (isConnected && statesPending);

  /*
    Home Assistant answered and refused the saved token: a revoked token, or
    the user it belonged to removed. Not "unreachable", which asks the
    household to wait or check the network; this one only goes away by
    reconnecting in Settings.
  */
  const tokenRejected = isConnected && statesError && isHaTokenRejected(statesErrorValue);

  const stateByEntity = useMemo(
    () => new Map(entities.map((e) => [e.entity_id, e])),
    [entities]
  );

  /**
   * Every tile's taps: the optimistic flip and its three exits, the §6
   * confirmation and the failure toast — `hooks/use-entity-action.ts`.
   * `confirmDialog` is that confirmation, rendered once for the page.
   */
  const { run, runMany, displayState, dialog: confirmDialog } = useEntityAction(stateByEntity);
  const intlLocale = useIntlLocale();

  /**
   * A room's entities as its tiles show them — the guess in front of the
   * poll — for the heading's summary. Each entity once, however many rows
   * name it; an entity the poll does not carry has nothing to summarise.
   */
  const shownEntities = (items: CatalogueItem[]): HAEntity[] => {
    const out: HAEntity[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (!hasEntity(item) || seen.has(item.entity_id)) continue;
      seen.add(item.entity_id);
      const polled = stateByEntity.get(item.entity_id);
      if (!polled) continue;
      const shown = displayState(item.entity_id);
      out.push(shown === undefined || shown === polled.state ? polled : { ...polled, state: shown });
    }
    return out;
  };

  /**
   * Grouped by `room_id`, never by the legacy free-text `room` column.
   * `rooms` already arrives ordered by position then name, so iterating it
   * directly gives the household's own order for free — do not re-sort.
   *
   * A `room_id` pointing at a room that no longer exists (the FK is
   * `ON DELETE SET NULL`, so it shouldn't, but it is asserted rather than
   * assumed) falls into the same "no room" bucket as a null one instead of
   * vanishing from the page.
   */
  const grouped = useMemo(() => {
    const byRoom = new Map<string, CatalogueItem[]>();
    for (const room of rooms) byRoom.set(room.id, []);
    const unroomed: CatalogueItem[] = [];
    for (const item of catalogue) {
      if (item.room_id && byRoom.has(item.room_id)) byRoom.get(item.room_id)!.push(item);
      else unroomed.push(item);
    }
    return { byRoom, unroomed };
  }, [catalogue, rooms]);

  /**
   * Camera feeds filed under a room, keyed like `grouped.byRoom` -- see
   * groupCamerasByRoom for which cameras are placed. Disabled cameras are
   * already filtered by `useCameras`, and the whole thing stands down if the
   * cameras plugin is switched off for the family.
   */
  const camerasByRoom = useMemo(
    () =>
      camerasEnabled
        ? groupCamerasByRoom(cameras, rooms.map((r) => r.id))
        : new Map<string, CameraConfig[]>(),
    [cameras, camerasEnabled, rooms],
  );

  /**
   * Which room a device is in is unknown while the rooms query is in flight
   * or after it failed. Grouping anyway would file every roomed device under
   * "No room" — the wrong-while-loading bug this branch has already paid for
   * twice on the devices screen. Devices still render (nothing about *them*
   * is unknown), just flat and without committing to a heading.
   */
  const roomsUnknown = roomsLoading || roomsError;

  /*
    The two rows above the rooms (components/home-assistant/room-shortcuts.tsx):
    the favourites in the family's order, and every scene and script, in the
    rooms' order once that is known. Both are shortcuts — each device stays in
    its room as well.
  */
  const favourites = useMemo(() => favouritesOf(catalogue), [catalogue]);
  const scenes = useMemo(() => scenesOf(catalogue, roomsUnknown ? [] : rooms), [catalogue, rooms, roomsUnknown]);
  /** The switches the family ticked into "All off" (Settings → Devices); no switch is in it otherwise. */
  const allOffSwitches = useMemo(() => allOffSwitchesOf(catalogue), [catalogue]);

  // ── Detail sheet ────────────────────────────────────────────────────────
  /**
   * The catalogue row whose sheet is open, or `null`.
   *
   * The *row*, not the entity: the sheet is headed with the household's own
   * name for the thing and their own photograph of it, and both of those live
   * in the catalogue rather than in Home Assistant. A row with no `entity_id`
   * can never get here — it is a bike or a lawnmower, and there is nothing to
   * open.
   */
  const [detailFor, setDetailFor] = useState<WithEntity | null>(null);

  /**
   * The entity the sheet reads, with this page's optimistic guess in front of
   * it.
   *
   * Two things it must not do. It must not disagree with the tile that opened
   * it: flip a lamp on and tap it within the settle, and a sheet reading the
   * raw poll would say "Off" underneath a tile saying "On" about the same lamp
   * on the same screen. And it must not refuse to open — an entity Home
   * Assistant has never reported (nothing configured, the instance down, an
   * `entity_id` nobody fixed after renaming it) still has a name and a picture
   * worth showing, so it opens as `unavailable`, which is the honest reading
   * and the one the sheet's own gate answers by offering no controls at all.
   */
  const detailEntity = useMemo((): HAEntity | null => {
    if (!detailFor) return null;
    const polled = stateByEntity.get(detailFor.entity_id);
    if (!polled) {
      return {
        entity_id: detailFor.entity_id,
        domain: domainOf(detailFor.entity_id),
        name: detailFor.name,
        state: "unavailable",
        attributes: {},
        // Empty, not `now`: we have never had a reading for this entity, so
        // there is no moment it last changed. The sheet omits the line rather
        // than dating our own ignorance to this second.
        last_changed: "",
      };
    }
    // The guess wins over the poll, as on the tile; with no guess the poll
    // stands as it is, `unavailable` and all — the sheet gates on that itself.
    const shown = displayState(detailFor.entity_id);
    return shown === undefined || shown === polled.state ? polled : { ...polled, state: shown };
  }, [detailFor, stateByEntity, displayState]);

  /*
    One tile for every row (components/home-assistant/entity-tile.tsx): what it
    says comes from the domain table, every tap goes through `run` above. A row
    with no entity behind it is a bike or a lawnmower: a picture and a name,
    nothing to open and nothing to press.
  */
  const renderTile = (item: CatalogueItem) =>
    hasEntity(item) ? (
      <EntityTile
        key={item.id}
        entityId={item.entity_id}
        entity={stateByEntity.get(item.entity_id)}
        displayState={displayState(item.entity_id)}
        name={item.name}
        imageUrl={item.image_url}
        size="regular"
        loading={awaitingFirstPoll}
        disabled={!isConnected || statesError}
        runTapTwice={runTapTwice}
        onOpen={() => setDetailFor(item)}
        run={run}
      />
    ) : (
      <PlainTile key={item.id} name={item.name} imageUrl={item.image_url} size="regular" />
    );

  /** The favourites row, then the scenes row: nothing when either is empty. */
  const shortcuts = (
    <>
      <FavouritesRow items={favourites} renderTile={renderTile} />
      <ScenesRow
        items={scenes}
        renderChip={(item) => (
          <RunChip
            key={item.id}
            entityId={item.entity_id}
            entity={stateByEntity.get(item.entity_id)}
            displayState={displayState(item.entity_id)}
            name={item.name}
            loading={awaitingFirstPoll}
            disabled={!isConnected || statesError}
            run={run}
            runTapTwice={runTapTwice}
          />
        )}
      />
    </>
  );

  const header = (
    <PageHeader
      icon={Home}
      title={t("title")}
      subtitle={t("subtitleRooms")}
      actions={
        <>
          {fetchingStates && (
            <Badge variant="outline" className="text-xs">
              <RefreshCw className="size-3 mr-1 animate-spin" />
              {t("refreshingBadge")}
            </Badge>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void refetchStates()}
            disabled={fetchingStates || !isConnected}
            aria-label={t("refreshAria")}
          >
            <RefreshCw className={`size-5 ${fetchingStates ? "animate-spin" : ""}`} />
          </Button>
          <Link href="/settings/homeassistant">
            <Button variant="ghost" size="icon" aria-label={t("settingsAria")}>
              <Settings className="size-5" />
            </Button>
          </Link>
        </>
      }
    />
  );

  const tabs = dashboards.length > 0 && (
    <SegmentedControl
      value={tab}
      onValueChange={selectTab}
      aria-label={t("viewsAria")}
      className="h-auto max-w-full flex-wrap self-start"
    >
      <SegmentedControlItem value={DEVICES_TAB} className="min-h-[44px] px-3 sm:min-h-0">
        {devicesTabLabel(settings, t("tabDevices"))}
      </SegmentedControlItem>
      {dashboards.map((dashboard) => (
        <SegmentedControlItem key={dashboard.id} value={dashboard.id} className="min-h-[44px] px-3 sm:min-h-0">
          {dashboard.title}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );

  // A dashboard tab is Home Assistant's page and nothing else: none of the
  // banners, tiles or dialogs below are about it.
  if (activeDashboard) {
    return (
      <main
        id="main-content"
        className="min-h-page p-4 md:p-8 md:pt-20 relative safe-area-inset"
      >
        <div className="page-gradient" />
        <div className="relative z-10 max-w-6xl xl:max-w-none mx-auto flex flex-col gap-6">
          {header}
          {tabs}
          <HaDashboardFrame dashboard={activeDashboard} baseUrl={embedBaseUrl(settings)} />
        </div>
      </main>
    );
  }

  return (
    <main
      id="main-content"
      className="min-h-page p-4 md:p-8 md:pt-20 relative safe-area-inset"
    >
      <div className="page-gradient" />
      <div className="relative z-10 max-w-6xl xl:max-w-none mx-auto flex flex-col gap-6">
        {header}
        {tabs}

        {/*
          We could not read the settings at all.

          Distinct from the two banners below, and it has to be: `isConnected`
          is falsy here as well, so without this the page would tell a
          household with a working Home Assistant that they had never
          connected one and should go and set it up. Nothing about their setup
          changed; we just cannot see it. The retry reloads the settings, not
          the entity states.
        */}
        {settingsError && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3"
          >
            <AlertTriangle className="size-5 shrink-0 text-destructive" strokeWidth={1.75} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-display text-base font-semibold">{t("settingsUnavailableTitle")}</p>
              <p className="text-sm text-muted-foreground">{t("settingsUnavailableBody")}</p>
            </div>
            <Button variant="outline" onClick={() => void refetchSettings()}>
              {t("unreachableRetry")}
            </Button>
          </div>
        )}

        {/*
          Not configured. A banner, not a full-page takeover: the rooms, the
          names and the pictures are ours, they are still true, and a wall
          panel that shows the house with the states greyed out is far more
          use than a page of nothing behind a "go to settings" button.
        */}
        {!loadingSettings && !settingsError && !isConnected && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-border bg-card/60 px-4 py-3"
          >
            <WifiOff className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-display text-base font-semibold">{t("notConnectedTitle")}</p>
              <p className="text-sm text-muted-foreground">{t("notConnectedDescription")}</p>
            </div>
            <Button variant="outline" asChild>
              <Link href="/settings/homeassistant">{t("notConnectedAction")}</Link>
            </Button>
          </div>
        )}

        {/*
          Configured but not answering. Deliberately a different message from
          the one above: "you have not set this up" and "the thing you set up
          is down" ask the household for different things.
        */}
        {/*
          Home Assistant refused the token. Its own banner, because the next
          step is its own: the settings page, which already knows how to ask
          for a new one (its reconnect state).
        */}
        {tokenRejected && (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 md:flex-row md:items-center"
          >
            <div className="flex min-w-0 items-center gap-3 md:flex-1">
              <AlertTriangle className="size-5 shrink-0 text-destructive" strokeWidth={1.75} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-display text-base font-semibold">{t("tokenRejectedTitle")}</p>
                <p className="text-sm text-muted-foreground">{t("tokenRejectedBody")}</p>
              </div>
            </div>
            <Button variant="outline" className="min-h-11 md:min-h-9 md:shrink-0" asChild>
              <Link href="/settings/homeassistant">{t("tokenRejectedAction")}</Link>
            </Button>
          </div>
        )}

        {isConnected && statesError && !tokenRejected && (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 md:flex-row md:items-center"
          >
            <div className="flex min-w-0 items-center gap-3 md:flex-1">
              <WifiOff className="size-5 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-display text-base font-semibold">{t("unreachableTitle")}</p>
                <p className="text-sm text-muted-foreground">{t("unreachableBody")}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 md:shrink-0">
              <Button variant="outline" className="min-h-11 md:min-h-9" onClick={() => void refetchStates()} disabled={fetchingStates}>
                {t("unreachableRetry")}
              </Button>
              <Button variant="ghost" className="min-h-11 md:min-h-9" asChild>
                <Link href="/settings/homeassistant">{t("unreachableSettings")}</Link>
              </Button>
            </div>
          </div>
        )}

        {catalogueLoading ? (
          /* Still finding out what is in the house. Not "there is nothing in
             the house" — those are different sentences and this page must
             not say the second one while the first is true. */
          <div className={ROOM_GRID} aria-busy="true">
            {[0, 1].map((group) => (
              <div key={group} className="flex flex-col gap-3">
                <Skeleton className="h-5 w-32 rounded-md" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {[0, 1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-28 w-full rounded-2xl" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : catalogueError ? (
          /* We could not read the catalogue at all — so we cannot honestly
             claim it is empty either. */
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3"
          >
            <AlertTriangle className="size-5 shrink-0 text-destructive" strokeWidth={1.75} aria-hidden="true" />
            <p className="min-w-0 flex-1 font-display text-base font-semibold">
              {t("unreachableTitle")}
            </p>
            <Button variant="outline" onClick={() => void refetchCatalogue()}>
              {t("unreachableRetry")}
            </Button>
          </div>
        ) : catalogue.length === 0 && !roomsLoading && !(camerasEnabled && camerasLoading) && camerasByRoom.size === 0 ? (
          <EmptyState
            icon={Boxes}
            title={t("noDevices")}
            description={t("noDevicesHint")}
            action={{
              label: t("noDevicesAction"),
              onClick: () => router.push("/settings/catalogue"),
              variant: "default",
            }}
          />
        ) : (
          <>
            {shortcuts}
            {roomsUnknown ? (
              <div className="flex flex-col gap-3">
                {roomsLoading && <Skeleton className="h-5 w-32 rounded-md" />}
                {/*
                  The devices are all here and all true; only the grouping is
                  missing, so this is a banner above them rather than a takeover.
                  It needs the retry its two neighbours have precisely because
                  this screen is the wall panel: nothing refocuses a window that
                  is never touched, so without a button a transient /api/rooms
                  500 leaves the whole house as one flat list until somebody
                  walks over and reloads the browser.
                */}
                {roomsError && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3"
                  >
                    <AlertTriangle className="size-5 shrink-0 text-destructive" strokeWidth={1.75} aria-hidden="true" />
                    <p className="min-w-0 flex-1 font-display text-base font-semibold">
                      {t("roomsUnavailable")}
                    </p>
                    <Button variant="outline" onClick={() => void refetchRooms()}>
                      {t("unreachableRetry")}
                    </Button>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 items-start gap-4">
                  {catalogue.map(renderTile)}
                </div>
              </div>
            ) : (
              <div className={ROOM_GRID}>
                {rooms.map((room) => {
                  const items = grouped.byRoom.get(room.id) ?? [];
                  const roomCameras = camerasByRoom.get(room.id) ?? [];
                  // A heading with nothing under it tells a wall panel nothing.
                  if (items.length === 0 && roomCameras.length === 0) return null;
                  return (
                    <RoomGroup
                      key={room.id}
                      room={room}
                      status={
                        items.length > 0 && !awaitingFirstPoll ? (
                          <RoomStatus
                            entities={shownEntities(items)}
                            intlLocale={intlLocale}
                            roomName={room.name}
                            runMany={runMany}
                            allOffSwitches={allOffSwitches}
                            disabled={!isConnected || statesError}
                          />
                        ) : undefined
                      }
                      feed={
                        roomCameras.length > 0 ? (
                          /*
                            Inside the room's card, so never wider than the card.
                            Below `lg` the room is the page's width and two feeds
                            sit side by side; from `lg` the card is a column of a
                            few hundred pixels and they stack.
                          */
                          <div className="w-full lg:[&>.grid]:grid-cols-1">
                            <CameraGrid cameras={roomCameras} columns={roomCameras.length === 1 ? 1 : 2} />
                          </div>
                        ) : undefined
                      }
                    >
                      {items.length > 0 ? items.map(renderTile) : null}
                    </RoomGroup>
                  );
                })}

                {grouped.unroomed.length > 0 && (
                  <RoomGroup room={null} unroomedLabel={t("unroomed")}>
                    {grouped.unroomed.map(renderTile)}
                  </RoomGroup>
                )}
              </div>
            )}
          </>
        )}

        {catalogue.length > 0 && isConnected && !statesError && (
          <div className="text-center text-xs text-muted-foreground pt-2">
            {t("autoRefreshNote", { seconds: POLL_MS / 1000 })}
          </div>
        )}
      </div>

      {/*
        The detail sheet, opened by any tile with an entity behind it.

        This replaces the sheet that used to live inline here — a state line, a
        handful of hard-coded media and vacuum buttons and a raw dump of
        `Object.entries(attributes)`, reachable from three domains. RFC-008
        §4.5: every entity-backed tile opens the same rich sheet, which brings
        its own per-domain controls, an honest 24h history and the confirmations
        of §6. The household's name and photograph come from the catalogue row;
        everything else comes from the entity.

        Mounted only while a row is chosen, so the sheet's history query — keyed
        on the entity — never runs for a sheet nobody has opened.
      */}
      {/*
        The §6 question, for whichever tile control raised it. One dialog for
        the whole page — see `useEntityAction` above.
      */}
      {confirmDialog}

      {detailFor && detailEntity && (
        <EntityDetailSheet
          open
          onOpenChange={(open) => {
            if (!open) setDetailFor(null);
          }}
          entity={detailEntity}
          displayName={detailFor.name}
          imageUrl={detailFor.image_url ?? undefined}
          roomName={rooms.find((r) => r.id === detailFor.room_id)?.name}
        />
      )}
    </main>
  );
}

/**
 * The rooms, as cards. One column below `lg`; from `lg` as many columns of at
 * least 26rem as fit — two on the kitchen's 1080×1920 portrait panel, three or
 * four on a 1920×1080 landscape one (the page drops its `max-w-6xl` from `xl`).
 * `items-start`: a room with two devices is not stretched to its neighbour's
 * height, and its heading stays at the top of its column.
 */
const ROOM_GRID =
  "flex flex-col gap-8 lg:grid lg:grid-cols-[repeat(auto-fill,minmax(26rem,1fr))] lg:items-start lg:gap-x-6 lg:gap-y-8";

/** A room heading plus its tiles. `room` null is the "No room" group. */
function RoomGroup({
  room,
  unroomedLabel,
  feed,
  status,
  children,
}: {
  room: Room | null;
  unroomedLabel?: string;
  /** What is on and open in the room, and "All off" — `RoomStatus`. */
  status?: React.ReactNode;
  /** Camera feeds for this room, shown first: the glanceable thing leads. */
  feed?: React.ReactNode;
  children: React.ReactNode;
}) {
  const Icon = room ? iconFor(room.icon) : Boxes;
  return (
    <motion.section
      data-room-card
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-3"
    >
      {/*
        Name, chips, "All off" on one line where they fit. Where they do not
        (a phone), RoomStatus puts "All off" beside the name and the chips on a
        line of their own underneath.
      */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10"
            style={
              room?.color
                ? { backgroundColor: `${room.color}20`, color: room.color }
                : undefined
            }
          >
            {/* eslint-disable-next-line react-hooks/static-components -- iconFor() hands back one of a fixed set of module-level icons, never a new component */}
            <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <h2 className="font-display text-lg font-medium">{room ? room.name : unroomedLabel}</h2>
        </div>
        {status}
      </div>
      {feed}
      {children != null && (
        /*
          As many tiles across as the card has room for at 14rem each: one on
          a phone and in a 1920×1080 panel's four room columns, two in the
          portrait panel's two, three or more where a room is the page's
          width. Fixed `sm:grid-cols-2` gave four-column cards 215 px tiles,
          and their names came out as "F." and "C.". `items-start`: a
          sensor's tile is as tall as a sensor, not as the thermostat beside it.
        */
        <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] items-start gap-4">
          {children}
        </div>
      )}
    </motion.section>
  );
}
