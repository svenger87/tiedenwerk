"use client";

import { useState, useRef, useId } from "react";
import { toast } from "sonner";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { Trash2, Plus } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChecklistItem } from "@/components/checklist-item";
import {
  useGiftIdeas,
  useCreateGiftIdea,
  useToggleGiftIdea,
  useDeleteGiftIdea,
} from "@/hooks";
import { useTranslations } from "next-intl";

interface GiftIdeasListProps {
  /** The birthday row the ideas hang on; null for a family member who has none yet. */
  birthdayId: string | null;
  /**
   * For a member without a row: creates the row their ideas hang on
   * (lib/birthday-list.ts memberGiftRow) and returns its id. Called once,
   * with the first idea.
   */
  ensureBirthday?: () => Promise<string>;
}

export function GiftIdeasList({ birthdayId: givenId, ensureBirthday }: GiftIdeasListProps) {
  const t = useTranslations("birthdays");
  const tCommon = useTranslations("common");
  const tComponents = useTranslations("components");
  const [newText, setNewText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const inputId = useId();
  // The row created for a member's first idea, until the page's list has it.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const birthdayId = givenId ?? createdId;
  const { data: fetched, isLoading: loading, isError, refetch } = useGiftIdeas(birthdayId);
  // Without a row there is nothing to load: no ideas yet.
  const ideas = birthdayId ? fetched : [];
  const isLoading = !!birthdayId && loading;
  const createIdea = useCreateGiftIdea();
  const toggleIdea = useToggleGiftIdea();
  const deleteIdea = useDeleteGiftIdea();

  const handleAdd = async () => {
    const text = newText.trim();
    if (!text) return;
    // The text stays in the field until the idea is saved: a failed add
    // used to clear it first and lose it without a word.
    try {
      let id = birthdayId;
      if (!id) {
        if (!ensureBirthday) return;
        id = await ensureBirthday();
        setCreatedId(id);
      }
      await createIdea.mutateAsync({ birthday_id: id, text });
      setNewText((current) => (current.trim() === text ? "" : current));
    } catch {
      toast.error(t("giftIdeaAddFailed"));
    }
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void handleAdd();
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {/* "Noch keine Ideen" only once it is known: it said so while loading and after a failure. */}
      {isLoading ? (
        <div className="flex flex-col gap-1.5" aria-busy="true">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-2/3" />
        </div>
      ) : (birthdayId && isError) || !ideas ? (
        <p className="flex flex-wrap items-center gap-x-2 py-1 text-sm text-destructive">
          {t("giftIdeasLoadFailed")}
          <Button variant="link" className="h-11 px-0" onClick={() => void refetch()}>
            {tComponents("retry")}
          </Button>
        </p>
      ) : ideas.length === 0 ? (
        <p className="text-sm text-muted-foreground py-1">{t("giftIdeasEmpty")}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {ideas.map((idea) => (
            <ChecklistItem
              key={idea.id}
              checked={idea.bought}
              onCheckedChange={(checked) =>
                void toggleIdea.mutate({ id: idea.id, bought: checked === true, birthday_id: idea.birthday_id })
              }
              label={idea.text}
              meta={
                <ConfirmDestructive
                  title={tCommon("confirmDeleteGiftTitle")}
                  description={tCommon("confirmDeleteGiftBody")}
                  onConfirm={() => void deleteIdea.mutate({ id: idea.id, birthday_id: idea.birthday_id })}
                >
                  {/* Was a 28px button that deleted on one tap, no undo. */}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-11 text-muted-foreground hover:text-destructive"
                    aria-label={t("removeGiftIdeaAria")}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </ConfirmDestructive>
              }
            />
          ))}
        </div>
      )}
      {/* Add row */}
      <div className="flex gap-2 mt-1">
        <label htmlFor={inputId} className="sr-only">{t("giftIdeaPlaceholder")}</label>
        <Input
          id={inputId}
          ref={inputRef}
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("giftIdeaPlaceholder")}
          className="h-11"
        />
        <Button
          size="icon"
          variant="outline"
          className="size-11 shrink-0"
          aria-label={t("addGiftIdea")}
          onClick={() => void handleAdd()}
          disabled={!newText.trim() || createIdea.isPending}
        >
          <Plus className="size-4" />
        </Button>
      </div>
    </div>
  );
}
