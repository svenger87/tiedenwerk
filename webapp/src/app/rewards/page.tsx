"use client";

import { useGrowthPoints } from "@/hooks/use-point-rewards";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBrowserValue } from "@/hooks/use-browser-value";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Gift, Palette, PawPrint, Settings2, Sparkles, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { personText, personTint } from "@/lib/person-color";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BOTTOM_SHEET } from "@/components/ui/sheet-placement";
import { ReactingCreature } from "@/components/pocket-money/creature-reaction";
import { CreatureLookEditor } from "@/components/pocket-money/creature-look-editor";
import { CelebrationOverlay } from "@/components/pocket-money/celebration-overlay";
import { StagesSheet } from "@/components/pocket-money/stages-sheet";
import { PointsSummary, RewardsPanel } from "@/components/pocket-money/rewards-panel";
import { CreatureShop } from "@/components/pocket-money/creature-shop";
import { ShopCard } from "@/components/pocket-money/shop-card";
import { useCreatureMood } from "@/hooks/use-creature-mood";
import {
  usePeople,
  usePocketMoneyAccounts,
  usePointTotals,
  useOwnedItems,
  useCreatures,
  useUpdateCreature,
  useKeyboardShortcuts,
  useSwipeNavigation,
} from "@/hooks";
import { creatureStage } from "@/lib/creatures/stage";
import { creatureChildren, stageProgress } from "@/lib/creatures/surfaces";
import { pointsStageWrites } from "@/lib/pocket-money/points";
import { hasDrawnArt, readLook, SHOP_SLOTS, shopItem, type AvatarStyle, type CreatureLook } from "@/lib/pocket-money/creatures";
import type { StageUp } from "@/lib/pocket-money/creature-reactions";
import { formatCents } from "@/lib/pocket-money/format";
import { formatDay } from "@/lib/format-day";
import type { Creature, Person, PocketMoneyAccount } from "@/types/database";
import { useFestival, useFestivalLook } from "@/hooks/use-festival";
import { useIntlLocale } from "@/hooks/use-intl-locale";

/**
 * Rewards (RFC-017 §4): each child's creature, large, and what their task
 * points buy. One child at a time, chosen at the top; `?child=<person id>`
 * opens a child's tab (the Creatures widget, a profile, a child's own device
 * at start -- lib/device-owner.ts).
 *
 * Only children with a creature switched on are here, and none of it needs a
 * pocket-money account: the points are the child's own (point_person_totals),
 * a reward request needs no PIN, and the creature grows with points unless a
 * parent set it to grow with the money in an account that exists.
 *
 * Redesigned after the page audit of 2026-12-09: on a phone the creature,
 * then the points (what can be spent now), the child's requests (withdraw;
 * a parent's Yes / No behind the settings PIN), the rewards, and the shop as
 * one card whose whole shop opens in a sheet (RFC-017 §5). From `lg` (a
 * tablet in landscape, a desktop, the 1080×1920 wall panel) the creature and
 * the points stand on the left and the rest on the right, with no text under
 * 16 px there.
 */
export default function RewardsPage() {
  useKeyboardShortcuts();
  useSwipeNavigation();
  const t = useTranslations("rewardsPage");
  const router = useRouter();
  const people = usePeople();
  const creatures = useCreatures();
  const children = creatureChildren(people.data, creatures.data);
  const [activeId, setActiveId] = useState<string | null>(null);

  // ?child=<person id>: read from the address, as the pocket-money page
  // does, rather than with useSearchParams and a Suspense boundary around the
  // whole page.
  const wantedChild = useBrowserValue(() => new URLSearchParams(window.location.search).get("child"), null);

  // A failed load is not "no creatures": that would offer a parent the setup
  // for creatures that exist. Said as a failure, with a retry.
  const failed = (people.isError && !people.data) || (creatures.isError && !creatures.data);
  if (failed) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-2xl space-y-6 p-4 sm:p-6 safe-area-inset" data-testid="rewards-error">
        <PageHeader title={t("title")} icon={Gift} />
        <ErrorState
          message={t("loadFailed")}
          onRetry={() => {
            if (people.isError) void people.refetch();
            if (creatures.isError) void creatures.refetch();
          }}
        />
      </main>
    );
  }

  if (people.isPending || creatures.isPending) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6 lg:max-w-6xl" data-testid="rewards-loading" aria-busy="true">
        <Skeleton className="h-11 w-48" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex flex-col items-center gap-3">
            <Skeleton className="size-56 rounded-3xl" />
            <Skeleton className="h-16 w-full max-w-sm" />
            <Skeleton className="h-14 w-40" />
          </div>
          <div className="space-y-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
          </div>
        </div>
      </main>
    );
  }

  if (children.length === 0) {
    return (
      <main id="main-content" className="p-6 max-w-2xl mx-auto space-y-6 safe-area-inset">
        <PageHeader title={t("title")} icon={Gift} />
        <EmptyState
          icon={PawPrint}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          action={{ label: t("emptyCta"), onClick: () => router.push("/settings/creatures") }}
        />
      </main>
    );
  }

  // The tab picked here, else the child the address asks for, else the first.
  const active =
    children.find((c) => c.person.id === activeId) ??
    children.find((c) => c.person.id === wantedChild) ??
    children[0];

  return (
    <main
      id="main-content"
      className="mx-auto w-full max-w-3xl space-y-5 p-4 pt-4 sm:p-6 safe-area-inset lg:max-w-6xl"
      data-testid="rewards-page"
      data-child={active.person.id}
    >
      <PageHeader
        title={t("title")}
        icon={Gift}
        // One row on a phone too: the title and a 44 px icon button, not
        // "Verwalten" dropped onto a row of its own.
        className="max-sm:flex-row max-sm:items-center max-sm:justify-between max-sm:[&>div:last-child]:w-auto max-sm:[&>div:last-child]:shrink-0"
        actions={
          <Button asChild variant="outline" size="icon" className="size-11">
            <Link href="/settings/creatures" aria-label={t("manage")} title={t("manage")} data-testid="rewards-manage">
              <Settings2 className="size-5" aria-hidden="true" />
            </Link>
          </Button>
        }
      />

      {children.length > 1 && (
        <ChildChips
          label={t("chooseChild")}
          options={children.map(({ person }) => person)}
          value={active.person.id}
          onChange={setActiveId}
        />
      )}

      {/* Keyed by child: the sheets, the draft look and the celebration
          belong to one child and start over for the next. */}
      <ChildRewards key={active.person.id} person={active.person} creature={active.creature} />
    </main>
  );
}

/**
 * The children as colour chips (the people's colours, as on the calendar),
 * one chosen. With more than fit, the row scrolls inside itself and fades at the
 * edge it continues past, so "Jo|" reads as "more this way".
 */
function ChildChips({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Person[];
  value: string;
  onChange: (id: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, []);
  // The chosen child in view: ?child= may pick one past the edge of a phone.
  useEffect(() => {
    row.current?.querySelector<HTMLElement>("[data-state=on]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value]);
  useEffect(() => {
    measure();
    const el = row.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  const fade =
    more.left && more.right
      ? "[mask-image:linear-gradient(to_right,transparent,black_2rem,black_calc(100%-2rem),transparent)]"
      : more.right
        ? "[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]"
        : more.left
          ? "[mask-image:linear-gradient(to_right,transparent,black_2.5rem)]"
          : "";
  return (
    <div ref={row} onScroll={measure} className={`-mx-1 max-w-full overflow-x-auto px-1 py-0.5 [scrollbar-width:none] ${fade}`} data-testid="child-chooser">
      {/* Radix's single toggle group, as before: radios with roving focus and
          arrow keys; only the look changed, to the people's colour chips. */}
      <SegmentedControl
        value={value}
        onValueChange={(v) => v && onChange(v)} // a second tap on the chosen chip sends "": keep it
        aria-label={label}
        className="h-auto justify-start gap-2 bg-transparent p-0"
      >
        {options.map((person) => {
          const on = person.id === value;
          return (
            <SegmentedControlItem
              key={person.id}
              value={person.id}
              className="min-h-11 shrink-0 gap-2 rounded-full bg-muted px-4 text-sm font-semibold text-muted-foreground data-[state=on]:bg-transparent data-[state=on]:shadow-none lg:text-base"
              style={on ? { backgroundColor: personTint(person.color), color: personText(person.color) } : undefined}
            >
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: on ? person.color : "hsl(var(--muted-foreground) / 0.5)" }}
                aria-hidden="true"
              />
              {person.name}
            </SegmentedControlItem>
          );
        })}
      </SegmentedControl>
    </div>
  );
}

type CelebrationKind = "evolution";

function ChildRewards({ person, creature }: { person: Person; creature: Creature }) {
  const t = useTranslations("rewardsPage");
  const intlLocale = useIntlLocale();
  const tPM = useTranslations("pocketMoney");
  const tShop = useTranslations("shop");
  const { data: accounts = [] } = usePocketMoneyAccounts();
  const account: PocketMoneyAccount | undefined = accounts.find((a) => a.person_id === person.id);
  const { ready: pointsReady, totalsFor } = usePointTotals();
  const { ready: ownedReady, ownedFor } = useOwnedItems();
  const owned = ownedFor(person.id);
  const updateCreature = useUpdateCreature();
  const mood = useCreatureMood(person.id);
  const pointThresholds = useGrowthPoints();

  const totals = totalsFor(person.id);
  const stage = creatureStage({ creature, account, earnedPoints: totals.earned, pointThresholds });
  const pointsMode = stage.mode === "points";
  const species = creature.species;
  const style = creature.style ?? "classic";
  const look = readLook(creature.look, owned);
  const festive = useFestivalLook();
  const festival = useFestival();
  const stageName = (tier: number) => tPM(`species.${species}.tier${tier}` as never);
  const currency = account?.currency ?? "EUR";
  const shopOn = creature.shop_enabled && hasDrawnArt(species);

  const [lookOpen, setLookOpen] = useState(false);
  const [stagesOpen, setStagesOpen] = useState(false);
  const [shopOpen, setShopOpen] = useState(false);
  const [celebration, setCelebration] = useState<CelebrationKind | null>(null);
  const [celebrationFrom, setCelebrationFrom] = useState(1);
  const [celebrationTo, setCelebrationTo] = useState<number | null>(null);
  // A stage-up reached by a tick arrives twice -- with the tick (the
  // creature's reaction) and once the points refetch (the effect below) --
  // and plays once, as on the pocket-money page.
  const lastCelebrated = useRef<{ to: number; at: number } | null>(null);

  const celebrateStage = useCallback((from: number, to: number) => {
    const last = lastCelebrated.current;
    if (last && last.to === to && Date.now() - last.at < 30_000) return;
    lastCelebrated.current = { to, at: Date.now() };
    setCelebrationFrom(from);
    setCelebrationTo(to);
    setCelebration("evolution");
  }, []);

  // Record the stage shown and celebrate a new one: the same rule as the
  // pocket-money page (pointsStageWrites), so the two pages agree on what was
  // seen. Waits for the points in points mode -- "not loaded yet" read as "no
  // points" would drop the stage and celebrate it coming back.
  useEffect(() => {
    if (pointsMode && !pointsReady) return;
    const { celebrate, update } = pointsStageWrites({
      stage,
      lastSeenTier: creature.last_seen_tier,
      storedBestTier: creature.best_tier,
    });
    if (celebrate) celebrateStage(creature.last_seen_tier ?? stage.tier - 1, stage.tier);
    if (Object.keys(update).length > 0) {
      updateCreature.mutateAsync({ personId: person.id, change: update }).catch(console.error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person.id, account?.balance_cents, stage.tier, pointsMode, pointsReady]);

  const handleCelebrationDone = useCallback(() => {
    setCelebration(null);
    setCelebrationTo(null);
  }, []);

  const progressValue = pointsMode ? totals.earned : (account?.balance_cents ?? 0);
  const progress = stageProgress(stage, progressValue);
  const shownLook = festive(look);

  // A festival outfit over something the child bought and wears: say so,
  // with the way to switch it off for this creature (look.festive = "off",
  // the same switch as in Change look), so "Kappe ✓ Angezogen" in the shop
  // and a Santa hat on the avatar do not contradict each other unexplained.
  const covered = ownedReady
    ? SHOP_SLOTS.filter((slot) => look[slot] && shownLook[slot] !== look[slot] && shopItem(look[slot]))
        .map((slot) => tShop(`items.${look[slot]}` as never))
    : [];
  const creatureName = look.name || person.name;
  const festiveEnd = festival?.end ? formatDay(new Date(`${festival.end}T12:00:00Z`), intlLocale, "dayMonth", "UTC") : null;
  const festiveOff = () => {
    const next: CreatureLook = { ...look, festive: "off" };
    updateCreature
      .mutateAsync({ personId: person.id, change: { look: next } })
      .catch(() => toast.error(t("festiveOffFailed")));
  };

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-10">
        <div className="space-y-5 lg:sticky lg:top-4">
          <section className="flex flex-col items-center space-y-3 text-center" aria-labelledby="creature-heading" data-testid="rewards-creature">
            {look.name && (
              <p className="text-2xl font-bold leading-tight" data-testid="creature-name">
                {look.name}
              </p>
            )}
            <ReactingCreature
              personId={person.id}
              onStageUp={({ from, to }: StageUp) => celebrateStage(from, to)}
              species={species}
              tier={stage.tier}
              style={style}
              // The festival's outfit on the avatar only: the editor and the shop show the child's own items.
              look={festive(look)}
              mood={mood}
              size={220}
              tappable
              label={stageName(stage.tier)}
              tapLabel={tPM("tapAvatarAria", { stage: stageName(stage.tier) })}
            />
            {covered.length > 0 && (
              <p className="max-w-sm text-sm text-muted-foreground lg:text-base" data-testid="festive-covers">
                <Sparkles className="mr-1.5 inline size-4 -translate-y-px text-month-primary" aria-hidden="true" />
                <span>
                  {festiveEnd
                    ? t("festiveCovers", { date: festiveEnd, name: creatureName, items: covered.join(", ") })
                    : t("festiveCoversNow", { name: creatureName, items: covered.join(", ") })}
                </span>
                <Button
                  variant="link"
                  className="h-auto min-h-11 px-1 py-0 align-middle text-sm lg:text-base"
                  disabled={updateCreature.isPending}
                  onClick={festiveOff}
                  data-testid="festive-off"
                >
                  {t("festiveOff", { name: creatureName })}
                </Button>
              </p>
            )}
            {hasDrawnArt(species) && (
              <Button
                variant="ghost"
                // Waits for the purchases: the editor saves the whole look, and
                // one opened before they load would take worn items off.
                disabled={!ownedReady}
                onClick={() => setLookOpen(true)}
                className="min-h-11 text-muted-foreground lg:text-base"
                data-testid="change-look"
              >
                <Palette className="size-4 mr-1.5" />
                {tPM("changeLook")}
              </Button>
            )}
            <h2 id="creature-heading" className="text-lg font-semibold text-muted-foreground">
              {person.name}
            </h2>
            <button
              type="button"
              onClick={() => setStagesOpen(true)}
              className="flex w-full max-w-sm flex-col items-center gap-1.5 rounded-xl border border-border/70 px-4 py-2.5 transition hover:bg-white/[0.04] hover:border-border active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-month-primary/50"
              // The visible stage and next step are the button's name; what it
              // opens is said after them, not instead of them.
              aria-haspopup="dialog"
              aria-describedby="stage-button-hint"
              data-testid="stage-button"
            >
              <span className="text-xl font-bold flex items-center gap-2" data-testid="stage-name">
                {stageName(stage.tier)}
                {stage.best > stage.tier && (
                  <span
                    className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-500 dark:text-amber-300"
                    title={tPM("bestStageTooltip")}
                  >
                    <Star className="size-3 fill-current" aria-hidden="true" />
                    {tPM("bestStageBadge", { stage: stageName(stage.best) })}
                  </span>
                )}
              </span>
              <Progress
                value={progress}
                className="h-2 w-full"
                aria-label={t("stageProgressAria", { percent: progress })}
                data-testid="stage-progress"
              />
              <span className="text-sm font-medium text-muted-foreground lg:text-base">
                {stage.next === null
                  ? tPM("maxStageHint")
                  : pointsMode
                    ? tPM("nextStageHintPoints", { stage: stageName(stage.next.tier), count: stage.next.at })
                    : tPM("nextStageHint", { stage: stageName(stage.next.tier), amount: formatCents(stage.next.at, currency, intlLocale) })}
              </span>
              <span id="stage-button-hint" className="sr-only">{tPM("stagesSheetOpenAria")}</span>
            </button>
          </section>

          <PointsSummary personId={person.id} />
        </div>

        <div className="space-y-6">
          <RewardsPanel personId={person.id} personName={person.name} showPoints={false} />

          {/* RFC-017 step 3: the shop, while a parent leaves it on, as one
              card whose whole shop opens in a sheet. Turned off, it is gone;
              what was bought stays on. */}
          {shopOn && ownedReady && pointsReady && (
            <ShopCard
              name={creatureName}
              species={species}
              tier={stage.tier}
              style={style}
              look={look}
              owned={owned}
              available={totals.available}
              onOpen={() => setShopOpen(true)}
            />
          )}
          {shopOn && !(ownedReady && pointsReady) && <Skeleton className="h-48 w-full" data-testid="creature-shop-loading" />}
        </div>
      </div>

      {shopOn && (
        <Dialog open={shopOpen} onOpenChange={setShopOpen}>
          <DialogContent
            className={`flex max-h-[min(85vh,calc(100dvh-2rem-var(--safety-banner-offset,0px)))] flex-col gap-0 p-0 sm:max-w-2xl ${BOTTOM_SHEET}`}
            data-testid="shop-sheet"
            // A purchase toast offers "Anziehen": tapping it must not count as
            // a tap outside the sheet (globals.css lets the toast take the tap).
            data-toasts-reachable=""
            onInteractOutside={(e) => {
              if ((e.target as Element | null)?.closest?.("[data-sonner-toaster]")) e.preventDefault();
            }}
          >
            <DialogHeader className="p-5 pb-3 text-left">
              <DialogTitle>{t("shopSheetTitle", { name: creatureName })}</DialogTitle>
              <DialogDescription>{tShop("intro", { name: creatureName })}</DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              {/* It waits for the purchases (and the points), as Change look does:
                  before they load every item would offer "Buy", an owned one too. */}
              {ownedReady && pointsReady && (
                <CreatureShop
                  personId={person.id}
                  name={creatureName}
                  species={species}
                  tier={stage.tier}
                  style={style}
                  look={look}
                  owned={owned}
                  totals={totals}
                  showHeading={false}
                />
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      <CelebrationOverlay
        kind={celebration}
        onDone={handleCelebrationDone}
        creature={{ species, style, look, from: celebrationFrom, to: celebrationTo ?? stage.tier }}
      />

      {/* A bottom sheet on a phone, the centred dialog from `sm` up (owner, 2026-12-10), as on the Taschengeld page. */}
      <Dialog open={lookOpen} onOpenChange={setLookOpen}>
        <DialogContent
          className={`flex max-h-[min(90vh,calc(100dvh-2rem-var(--safety-banner-offset,0px)))] flex-col gap-0 p-0 sm:max-w-2xl ${BOTTOM_SHEET} max-sm:max-h-[min(85vh,var(--bottom-sheet-ceiling))]`}
          data-testid="look-sheet"
        >
          <DialogHeader className="p-5 pb-3 text-left">
            <DialogTitle>{tPM("changeLookTitle")}</DialogTitle>
            <DialogDescription>{tPM("changeLookDescription")}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
            {lookOpen && (
              <CreatureLookEditor
                species={species}
                tier={stage.tier}
                style={style}
                look={look}
                owned={owned}
                childName={person.name}
                saving={updateCreature.isPending}
                onCancel={() => setLookOpen(false)}
                onSave={({ style: nextStyle, look: nextLook }: { style: AvatarStyle; look: CreatureLook }) =>
                  updateCreature
                    .mutateAsync({ personId: person.id, change: { style: nextStyle, look: nextLook } })
                    .then(() => setLookOpen(false))
                    .catch(() => toast.error(tPM("avatarStyleSaveFailed")))
                }
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <StagesSheet
        open={stagesOpen}
        onOpenChange={setStagesOpen}
        species={species}
        avatarStyle={style}
        look={look}
        stage={stage}
        currency={currency}
        mood={mood}
      />
    </>
  );
}
