-- migrations/127_bring_spec.sql — the amount and note last agreed with Bring!.
--
-- The Bring! sync (src/lib/bring-sync.ts) compared only ticks. An amount or a
-- note changed after an item was on both lists — 1 L made 3 L on the kitchen
-- wall, "fettarm" added in the item sheet — never reached Bring!, and a
-- change made in the Bring! app never came back.
--
-- Comparing the two specifications alone cannot say which side changed, for
-- the same reason bring_checked exists (005_bring_pull_sync.sql). This is
-- the specification ("2 L, fettarm") both sides last agreed on: the side
-- that differs from it changed it. NULL means nothing agreed yet; the first
-- sync records it.
--
-- Additive and idempotent: safe on every boot, and an older image simply
-- never reads it. Numbered 127, not 126: 126 is taken by a parallel change.

ALTER TABLE public.shopping_items ADD COLUMN IF NOT EXISTS bring_spec TEXT;
