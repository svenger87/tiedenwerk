"use client";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { ArrowUp, ArrowDown, Trash2 } from "lucide-react";
import { playerRequest } from "@/hooks/use-media-player-state";
import { Button } from "@/components/ui/button";

export function Queue({ id }: { id: string }) {
  const t = useTranslations("media");
  const items = useQuery<{ items: { name: string; queue_item_id: string }[] }>({
    queryKey: ["media-queue", id],
    queryFn: () => playerRequest(id, { kind: "queue" }),
    refetchInterval: 10000,
  });
  const edit = useMutation({
    mutationFn: (command: object) => playerRequest(id, command),
    onSuccess: () => items.refetch(),
  });
  if (items.isLoading) return <p>{t("browseLoading")}</p>;
  if (items.isError) return <p>{t("browseFailed")}</p>;
  if (!items.data?.items.length) return <p>{t("browseEmpty")}</p>;
  return (
    <>
      <Button
        className="min-h-11"
        variant="outline"
        disabled={edit.isPending}
        onClick={() => edit.mutate({ kind: "clear" })}
      >
        {t("clearQueue")}
      </Button>
      {edit.isError && <p role="status">{t("commandFailed")}</p>}
      <ol>
        {items.data.items.map(({ name, queue_item_id: item }, index) => (
          <li className="flex items-center gap-1" key={item}>
            <span className="flex-1 truncate">{name}</span>
            <Button
              className="size-11"
              variant="ghost"
              aria-label={t("up")}
              disabled={edit.isPending || !index}
              onClick={() => edit.mutate({ kind: "move", item, shift: -1 })}
            >
              <ArrowUp />
            </Button>
            <Button
              className="size-11"
              variant="ghost"
              aria-label={t("down")}
              disabled={edit.isPending || index === items.data.items.length - 1}
              onClick={() => edit.mutate({ kind: "move", item, shift: 1 })}
            >
              <ArrowDown />
            </Button>
            <Button
              className="size-11"
              variant="ghost"
              aria-label={t("remove")}
              disabled={edit.isPending}
              onClick={() => edit.mutate({ kind: "remove", item })}
            >
              <Trash2 />
            </Button>
          </li>
        ))}
      </ol>
    </>
  );
}
