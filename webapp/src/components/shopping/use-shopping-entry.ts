"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent, type MouseEvent } from "react";
import { useCatalogSearch, type CatalogSearchResult } from "@/hooks/use-item-catalog";
import type { useShoppingActions } from "./use-shopping-actions";

type Actions = Pick<ReturnType<typeof useShoppingActions>, "addText" | "addSuggestion">;

/** The same entry field on the board and in the standalone shopping app. */
export function useShoppingEntry(actions: Actions, limit = 20) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [value, setValue] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(-1);
  const saving = useRef(false);
  const edit = useRef(0);

  const search = useCatalogSearch(value, { enabled: value.trim().length >= 2 });
  const results = search.data?.slice(0, limit) ?? [];
  const visible = expanded && results.length > 0;
  const activeId = visible && results[active] ? `${listId}-${active}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  function change(text: string) {
    edit.current++;
    setValue(text);
    setExpanded(text.trim().length >= 2);
    setActive(-1);
  }

  function close() {
    setExpanded(false);
    setActive(-1);
  }

  async function submit(suggestion?: CatalogSearchResult) {
    if (saving.current || !value.trim()) return;
    saving.current = true;
    const submitted = edit.current;
    const focus = document.activeElement;
    close();
    try {
      const ok = suggestion
        ? await actions.addSuggestion(suggestion, value)
        : await actions.addText(value, search.data);
      // A slow save must never clear the next item or steal focus from it.
      if (ok && edit.current === submitted) {
        change("");
        if (document.activeElement === focus) inputRef.current?.focus({ preventScroll: true });
      }
    } finally {
      saving.current = false;
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) void submit(visible ? results[active] : undefined);
    } else if (event.key === "Escape") {
      close();
    } else if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setExpanded(true);
      const n = results.length;
      setActive(event.key === "ArrowDown" ? (active + 1) % n : active <= 0 ? n - 1 : active - 1);
    }
  }

  return {
    inputRef, value, change, submit, results, visible, loading: search.isLoading,
    field: {
      role: "combobox",
      "aria-autocomplete": "list" as const,
      "aria-expanded": visible,
      "aria-controls": visible ? listId : undefined,
      "aria-activedescendant": activeId,
      autoComplete: "off",
      enterKeyHint: "done" as const,
      value,
      onChange: (event: ChangeEvent<HTMLInputElement>) => change(event.target.value),
      onKeyDown,
      onFocus: () => setExpanded(true),
      onBlur: close,
    },
    list: { id: listId, role: "listbox" },
    option: (item: CatalogSearchResult, index: number) => ({
      id: `${listId}-${index}`,
      role: "option",
      tabIndex: -1,
      "aria-selected": index === active,
      // Let the input keep focus until click. A drag over a row should not buy it.
      onMouseDown: (event: MouseEvent) => event.preventDefault(),
      onClick: () => void submit(item),
    }),
  };
}
