-- RFC-003. The existing HA rows and their IDs remain unchanged.
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.media_players'::regclass
                AND conname='media_players_supported_driver') THEN
   ALTER TABLE public.media_players DROP CONSTRAINT IF EXISTS media_players_driver_check,
     ADD CONSTRAINT media_players_supported_driver CHECK (driver IN ('home_assistant','music_assistant'));
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS media_players_ma_identity
 ON public.media_players (family_id, (config->>'player_id')) WHERE driver='music_assistant';
