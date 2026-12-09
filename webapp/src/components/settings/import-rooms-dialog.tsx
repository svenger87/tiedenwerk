"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  RoomImportError,
  useImportCatalogueRooms,
  useRoomImportProposal,
  type ProposedRoom,
  type RoomImportProposal,
} from "@/hooks/use-catalogue";

const NAME_MAX = 80;
/** Titles listed under a room before "and N more". */
const SHOWN_DEVICES = 6;

interface Edit {
  name: string;
  include: boolean;
}

/**
 * Settings → Things in your house → "Fill in rooms from Home Assistant".
 *
 * Shows what the import would do — each Home Assistant area as a room, with
 * the devices that would move into it — and changes nothing until Import is
 * pressed. A room the family already has keeps its name and its devices; only
 * devices without a room are listed. A failure is said, never turned into
 * "nothing to do".
 */
export function ImportRoomsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("catalogue");
  const tCommon = useTranslations("common");
  const proposal = useRoomImportProposal(open);

  let body: React.ReactNode;
  // Retry: react-query puts a refetch after an error back to "pending", so
  // `isLoading` is true again and the failure (and its button) is replaced by
  // this spinner line while it asks. A second failure then reads as a new answer.
  if (proposal.isLoading) {
    body = (
      <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" />
        {t("importLoading")}
      </div>
    );
  } else if (proposal.error) {
    const reason = proposal.error instanceof RoomImportError ? proposal.error.reason : "";
    body = (
      <div className="flex flex-col gap-3 py-4">
        <p role="alert" className="text-sm text-destructive">
          {reason === "ha_not_connected"
            ? t("importNotConnected")
            : reason === "import_failed"
              ? t("importReadFailed")
              : t("importUnreachable")}
        </p>
        <Button variant="outline" className="min-h-11 self-start" onClick={() => void proposal.refetch()}>
          {t("importRetry")}
        </Button>
      </div>
    );
  } else if (proposal.data) {
    body = <ProposalForm proposal={proposal.data} onDone={() => onOpenChange(false)} onCancel={() => onOpenChange(false)} />;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(85vh,calc(100dvh-2rem-var(--safety-banner-offset,0px)))] flex-col">
        <DialogHeader>
          <DialogTitle>{t("importTitle")}</DialogTitle>
          <DialogDescription>{t("importIntro")}</DialogDescription>
        </DialogHeader>
        {body}
        {!proposal.data && (
          <DialogFooter>
            <Button variant="outline" className="min-h-11" onClick={() => onOpenChange(false)}>
              {tCommon("cancel")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A room the family has already, with nothing to move into it, starts off: importing it would do nothing. */
function defaultEdit(room: ProposedRoom): Edit {
  return { name: room.name, include: !room.existingRoomId || room.assign.length > 0 };
}

/**
 * A scrolling list that says so: a fade over its bottom edge while there is more
 * below, gone at the end. At 390 px the dialog's own height cuts the list off and
 * nothing else shows it goes on.
 */
function ScrollCue({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  }, []);
  // The list changing size (the dialog's height, a window resize): watched once.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  // Its content changing (a room switched off, a name typed, a fresh proposal)
  // moves scrollHeight without resizing the box: measured after every render,
  // on purpose. setMore bails out when the answer is the same.
  useEffect(measure);
  return (
    <div className="relative flex min-h-0 flex-col">
      <ul ref={ref} onScroll={measure} data-import-list className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 py-1">
        {children}
      </ul>
      {more && (
        <div
          aria-hidden="true"
          data-import-scroll-cue
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-background to-transparent"
        />
      )}
    </div>
  );
}

function ProposalForm({
  proposal,
  onDone,
  onCancel,
}: {
  proposal: RoomImportProposal;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("catalogue");
  const tCommon = useTranslations("common");
  const apply = useImportCatalogueRooms();
  // Only what the household changed is kept, by area; anything else is the
  // proposal's own default. A fresh proposal (Retry, a refetch) can bring an
  // area that was not there when the dialog opened: it gets its default, and
  // what was typed for the others stays.
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [failed, setFailed] = useState(false);

  const editOf = (room: ProposedRoom): Edit => edits[room.areaId] ?? defaultEdit(room);
  const change = (room: ProposedRoom, patch: Partial<Edit>) =>
    setEdits((prev) => ({ ...prev, [room.areaId]: { ...(prev[room.areaId] ?? defaultEdit(room)), ...patch } }));
  const included = proposal.rooms.filter((r) => editOf(r).include);
  const blank = included.some((r) => editOf(r).name.trim() === "");
  const canImport = included.length > 0 && !blank && !apply.isPending;

  async function submit() {
    setFailed(false);
    try {
      const result = await apply.mutateAsync(
        proposal.rooms.map((r) => ({
          areaId: r.areaId,
          name: editOf(r).name.trim(),
          include: editOf(r).include,
          assign: r.assign.map((a) => a.catalogueItemId),
        })),
      );
      toast.success(
        t("importDone", { rooms: result.createdRooms, devices: result.assigned, skipped: result.skipped ?? 0 }),
      );
      onDone();
    } catch {
      setFailed(true);
    }
  }

  if (proposal.rooms.length === 0) {
    return (
      <>
        <p className="py-6 text-sm text-muted-foreground">{t("importNone")}</p>
        <DialogFooter>
          <Button variant="outline" className="min-h-11" onClick={onCancel}>
            {tCommon("cancel")}
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <ScrollCue>
        {proposal.rooms.map((room) => {
          const edit = editOf(room);
          const empty = edit.include && edit.name.trim() === "";
          const titles = room.assign.map((a) => a.title);
          return (
            <li key={room.areaId} className="rounded-lg border border-border p-3" data-area={room.areaId}>
              <div className="flex items-center gap-2">
                <label className="flex size-11 shrink-0 items-center justify-center">
                  <Switch
                    checked={edit.include}
                    onCheckedChange={(include) => change(room, { include })}
                    aria-label={t("importInclude", { name: room.name })}
                  />
                </label>
                {room.existingRoomId ? (
                  // A room that exists keeps its name: it is only filled, so it is
                  // text, not a field that looks editable and is not.
                  <p
                    data-room-name
                    className={`flex h-11 min-w-0 flex-1 items-center text-base font-medium ${edit.include ? "" : "text-muted-foreground"}`}
                  >
                    <span className="truncate">{room.name}</span>
                  </p>
                ) : (
                  <Input
                    value={edit.name}
                    maxLength={NAME_MAX}
                    disabled={!edit.include}
                    aria-invalid={empty}
                    aria-label={t("importRoomName", { name: room.name })}
                    className="h-11 min-w-0 flex-1 text-base"
                    onChange={(e) => change(room, { name: e.target.value })}
                  />
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 pl-[3.25rem] text-xs text-muted-foreground">
                <Badge variant={room.existingRoomId ? "secondary" : "outline"}>
                  {room.existingRoomId ? t("importExisting") : t("importNew")}
                </Badge>
                <span>{t("importMoves", { count: room.assign.length })}</span>
              </div>
              {empty && (
                <p role="alert" className="mt-1 pl-[3.25rem] text-xs text-destructive">
                  {t("importNameRequired")}
                </p>
              )}
              {titles.length > 0 && (
                <p className="mt-1 break-words pl-[3.25rem] text-sm">
                  {titles.slice(0, SHOWN_DEVICES).join(", ")}
                  {titles.length > SHOWN_DEVICES && (
                    <span className="text-muted-foreground"> {t("importMore", { count: titles.length - SHOWN_DEVICES })}</span>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ScrollCue>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t("importFailed")}
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" className="min-h-11" disabled={apply.isPending} onClick={onCancel}>
          {tCommon("cancel")}
        </Button>
        <Button className="min-h-11" disabled={!canImport} onClick={() => void submit()}>
          {apply.isPending && <Loader2 className="mr-2 size-4 animate-spin" />}
          {t("importAction")}
        </Button>
      </DialogFooter>
    </>
  );
}
