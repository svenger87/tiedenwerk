"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download, Eraser, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  NOTE_BRUSH_SIZES,
  NOTE_BRUSH_SIZE_NAMES,
  NOTE_COLORS,
  NOTE_COLOR_NAMES,
  noteExportFilename,
  notePngBlob,
  type NoteStroke,
} from "@/lib/note";
import { NoteCanvas } from "@/components/note-canvas";

/**
 * The drawing half of a note: one big sheet of paper and MS Paint's
 * worth of tools -- colours, three brush sizes, an eraser, undo, clear
 * and the PNG export -- over a NoteCanvas. It stands in the note sheet
 * (components/notes/note-sheet.tsx), which owns the strokes, who drew
 * them, the pin and the one Save; the editor owns the tools.
 *
 * Every pen and brush is named for what it is ("Rot", "Dick"): eight
 * buttons all called "Stiftfarbe" could not be told apart by ear. The
 * paper is the family's (Settings -> Notes): what you draw on is what
 * gets pinned, and the PNG export is printed on it too.
 */
export interface NoteEditorProps {
  strokes: NoteStroke[];
  onStrokesChange: (strokes: NoteStroke[]) => void;
  /** The family's paper colour, so the editor writes on the paper the displays show. */
  paperColor: string;
}

export function NoteEditor({ strokes, onStrokesChange, paperColor }: NoteEditorProps) {
  const t = useTranslations("note");
  const [color, setColor] = useState<string>(NOTE_COLORS[0]);
  const [brushSize, setBrushSize] = useState<number>(NOTE_BRUSH_SIZES[1]);
  const [erasing, setErasing] = useState(false);
  const [undoSignal, setUndoSignal] = useState(0);
  const [clearSignal, setClearSignal] = useState(0);

  const exportPng = async () => {
    if (strokes.length === 0) return;
    const blob = await notePngBlob(strokes, paperColor);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = noteExportFilename();
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <div className="space-y-3">
      {/* The paper first: on a phone the tools below it scroll, the paper does not. */}
      <div className="rounded-xl border border-border bg-card p-1.5 elev-sm">
        <NoteCanvas
          strokes={strokes}
          onStrokesChange={onStrokesChange}
          color={color}
          brushSize={brushSize}
          erasing={erasing}
          paperColor={paperColor}
          undoSignal={undoSignal}
          clearSignal={clearSignal}
        />
      </div>

      {/* The tools: wrap-friendly rows of touch-sized controls. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("penColour")}>
          {NOTE_COLORS.map((c, i) => (
            <button
              key={c}
              type="button"
              aria-label={t(`penColours.${NOTE_COLOR_NAMES[i]}`)}
              aria-pressed={!erasing && color === c}
              onClick={() => {
                setColor(c);
                setErasing(false);
              }}
              className={`size-11 rounded-full border-2 transition-transform ${
                !erasing && color === c ? "scale-110 border-foreground" : "border-black/20"
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>

        <div className="flex items-center gap-1.5" role="group" aria-label={t("brushSize")}>
          {NOTE_BRUSH_SIZES.map((size, i) => (
            <button
              key={size}
              type="button"
              aria-label={t(`brushSizes.${NOTE_BRUSH_SIZE_NAMES[i]}`)}
              aria-pressed={brushSize === size}
              onClick={() => setBrushSize(size)}
              className={`flex size-11 items-center justify-center rounded-lg border transition-colors ${
                brushSize === size ? "border-foreground bg-accent" : "border-border hover:bg-accent/50"
              }`}
            >
              <span
                className="rounded-full bg-foreground"
                style={{ width: Math.max(4, size / 2), height: Math.max(4, size / 2) }}
                aria-hidden="true"
              />
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant={erasing ? "default" : "outline"}
            className="h-11 gap-2"
            aria-pressed={erasing}
            onClick={() => setErasing((v) => !v)}
          >
            <Eraser className="size-5" aria-hidden="true" />
            {t("eraser")}
          </Button>
          <Button type="button" variant="outline" className="h-11 gap-2" onClick={() => setUndoSignal((n) => n + 1)}>
            <Undo2 className="size-5" aria-hidden="true" />
            {t("undo")}
          </Button>
          <Button type="button" variant="outline" className="h-11 gap-2" onClick={() => setClearSignal((n) => n + 1)}>
            <Trash2 className="size-5" aria-hidden="true" />
            {t("clear")}
          </Button>
          <Button type="button" variant="outline" className="h-11 gap-2" onClick={exportPng} disabled={strokes.length === 0}>
            <Download className="size-5" aria-hidden="true" />
            {t("exportPng")}
          </Button>
        </div>
      </div>

      {strokes.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
    </div>
  );
}
