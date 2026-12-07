/**
 * The Home Assistant services a screen may ask for, as (domain, service)
 * pairs: exactly the ones the screens' own controls send, and nothing else.
 *
 * The screens' service route (app/api/homeassistant/services/route.ts) refuses
 * every other pair with 403 `SERVICE_NOT_ALLOWED`, before Home Assistant is
 * contacted and before the family's cars are read. The car guard
 * (lib/vehicles/control-guard.ts) looks at the entities a call names, so it
 * cannot see a call that reaches the car without naming one:
 * `conversation.process` with "turn on the Model Y charger", an integration's
 * own service addressing the car by its VIN (`tesla_custom.api`,
 * `mbapi2020.doors_unlock`), `python_script`, `shell_command`,
 * `rest_command`, `pyscript`, or `scene.create` capturing the car while its
 * control is on and `scene.apply` replaying it later. An allowlist closes all
 * of those at once, and any integration domain nobody has thought of yet.
 *
 * Scenes and scripts defined in Home Assistant stay runnable (`scene.turn_on`,
 * `script.turn_on`, `automation.trigger`): what they do is the household's own
 * configuration, an accepted gap (owner, 2026-12-07).
 *
 * Adding a control means adding its pair here: e2e/ha-services-allowlist-
 * completeness.spec.ts collects every descriptor the screens can send and
 * fails on one that is missing (and on an entry here no screen sends).
 * The assistant has its own, narrower list (lib/home/policy.ts).
 */
const SERVICES = {
  // The tile switch and the sheet (entity-actions.tsx LightActions); the room
  // heading's "All off" (room-status.tsx) sends light.turn_off for the lamps.
  light: ["turn_on", "turn_off"],
  // Tile switch, sheet ToggleActions (via useToggleEntity), "All off" for the
  // switches the family ticked into it.
  switch: ["turn_on", "turn_off"],
  input_boolean: ["turn_on", "turn_off"],
  // Tile switch and sheet FanActions.
  fan: ["turn_on", "turn_off", "set_percentage", "set_preset_mode", "oscillate", "set_direction"],
  // Tile Open/Stop/Close and sheet CoverActions (position and tilt).
  cover: [
    "open_cover",
    "close_cover",
    "stop_cover",
    "set_cover_position",
    "open_cover_tilt",
    "close_cover_tilt",
    "stop_cover_tilt",
    "set_cover_tilt_position",
  ],
  // Tile Lock/Unlock and sheet LockActions (Open for a door that latches).
  lock: ["lock", "unlock", "open"],
  // Tile play/pause, sheet MediaPlayerActions, and the media player plugin
  // (hooks/use-media-player-state.ts useMediaCommand: seek, play_media).
  media_player: [
    "turn_on",
    "turn_off",
    "media_play",
    "media_pause",
    "media_play_pause",
    "media_stop",
    "media_next_track",
    "media_previous_track",
    "media_seek",
    "play_media",
    "volume_set",
    "volume_mute",
    "select_source",
    "select_sound_mode",
    "shuffle_set",
    "repeat_set",
  ],
  // Tile ± and sheet ClimateActions.
  climate: [
    "turn_on",
    "turn_off",
    "set_hvac_mode",
    "set_temperature",
    "set_humidity",
    "set_preset_mode",
    "set_fan_mode",
    "set_swing_mode",
    "set_swing_horizontal_mode",
  ],
  // Sheet VacuumActions.
  vacuum: ["start", "pause", "stop", "return_to_base", "locate", "clean_spot", "set_fan_speed"],
  // Sheet AlarmActions.
  alarm_control_panel: [
    "alarm_disarm",
    "alarm_arm_home",
    "alarm_arm_away",
    "alarm_arm_night",
    "alarm_arm_vacation",
    "alarm_arm_custom_bypass",
  ],
  // Tile switch and sheet HumidifierActions.
  humidifier: ["turn_on", "turn_off", "set_humidity", "set_mode"],
  // Tile run button, room-screen scene chips, sheet SceneActions (a running
  // script can be stopped). HA-defined: an accepted gap, see above.
  scene: ["turn_on"],
  script: ["turn_on", "turn_off"],
  // Sheet AutomationActions: Run now, and its on/off switch.
  automation: ["trigger", "turn_on", "turn_off"],
  // Tile press and sheet ButtonActions.
  button: ["press"],
  input_button: ["press"],
  // Tile stepper / select and sheet NumberActions / SelectActions.
  number: ["set_value"],
  input_number: ["set_value"],
  select: ["select_option"],
  input_select: ["select_option"],
  // Sheet CounterActions and TimerActions.
  counter: ["increment", "decrement", "reset"],
  timer: ["start", "pause", "cancel", "finish"],
  // Sheet DateTimeActions.
  date: ["set_value"],
  time: ["set_value"],
  datetime: ["set_value"],
  input_datetime: ["set_datetime"],
  // Sheet TextActions.
  text: ["set_value"],
  input_text: ["set_value"],
  // Sheet UpdateActions.
  update: ["install", "skip", "clear_skipped"],
  // Tile switch and sheet SirenActions.
  siren: ["turn_on", "turn_off"],
  // Sheet RemoteActions (turn_on also starts an activity).
  remote: ["turn_on", "turn_off"],
  // Tile Open/Close and sheet ValveActions.
  valve: ["open_valve", "close_valve", "stop_valve", "set_valve_position"],
  // Sheet LawnMowerActions.
  lawn_mower: ["start_mowing", "pause", "dock"],
  // Sheet WaterHeaterActions.
  water_heater: ["turn_on", "turn_off", "set_temperature", "set_operation_mode", "set_away_mode"],
  // Sheet CameraActions.
  camera: ["turn_on", "turn_off"],
  // Sheet FallbackActions: the one generic pair for an entity of a domain the
  // sheet does not know. Not toggle, restart, reload or update_entity — no
  // screen sends them.
  homeassistant: ["turn_on", "turn_off"],
} as const satisfies Record<string, readonly string[]>;

export const SCREEN_SERVICES: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(Object.entries(SERVICES).map(([domain, services]) => [domain, Object.freeze([...services])])),
);

const ALLOWED: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(SCREEN_SERVICES).map(([domain, services]) => [domain, new Set(services)]),
);

/** May a screen ask Home Assistant for `domain.service`? Own entries only, never the prototype's. */
export function screenMayCall(domain: string, service: string): boolean {
  return ALLOWED.get(domain)?.has(service) === true;
}

/*
  media_player.play_media is one pair, but what it does is up to the
  integration that receives it. Alexa Media Player reads media_content_type
  "custom" as a sentence spoken to Alexa ("turn on the Model Y climate"),
  "routine" as one of the household's routines and "sequence" as a raw
  command: a car command that names no entity, so the car guard cannot see
  it. The screens send play_media only from the media browse view
  (components/media/player-card.tsx, components/layouts/home-widgets/media.tsx
  via hooks/use-media-player-state.ts useMediaCommand), and only with the two
  fields of a node Home Assistant's browse_media returned
  (plugins/media/drivers/home-assistant.ts browseNodesFromHa: `media_content_id`
  and `media_content_type`). So that is all that passes: exactly those two
  string fields, with a content type a browse result carries.
*/

/**
 * The media_content_type values Home Assistant's browse_media returns for a
 * playable node: its own MediaType and MediaClass names (what most players'
 * browse uses), plus the few integrations' own types for the libraries a
 * family browses (Sonos favourites, Music Assistant, Squeezebox, Plex).
 * Matched in lower case. Never "custom", "routine", "sequence", "skill",
 * "tts" or a provider name such as "AMAZON_MUSIC": those are Alexa Media
 * Player's command channels, and no browse produces them.
 */
const BROWSE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  // homeassistant.components.media_player.const MediaType
  "album",
  "app",
  "apps",
  "artist",
  "channel",
  "channels",
  "composer",
  "contributing_artist",
  "episode",
  "game",
  "genre",
  "image",
  "movie",
  "music",
  "playlist",
  "podcast",
  "season",
  "track",
  "tvshow",
  "url",
  "video",
  // MediaClass names radio, Plex, Apple TV and Frontier Silicon browse use as the type
  "station",
  "clip",
  "mixed",
  "photo",
  "podcast_episode",
  // MediaClass names some browse results use as the type
  "directory",
  "tv_show",
  // Sonos favourites; Music Assistant, Squeezebox and Plex library nodes
  "favorite_item_id",
  "favorite",
  "favorites",
  "radio",
  "audiobook",
  "folder",
  "show",
]);

/**
 * A media source's playable item (local media, Radio Browser, DLNA, a camera
 * recording) carries its MIME type as the content type; HLS and DASH streams
 * an application type.
 */
const BROWSE_MIME_TYPE = /^(?:(?:audio|video|image)\/[a-z0-9][a-z0-9.+-]*|application\/(?:x-mpegurl|vnd\.apple\.mpegurl|dash\+xml|ogg))$/;

/** Spotify's browse prefixes its types (`spotify://playlist`, `spotify://track`). */
const SPOTIFY_TYPE = /^spotify:\/\/[a-z_]+$/;

/** Home Assistant's text-to-speech media source: plays a message the URL spells out. */
const TTS_SOURCE = /^media-source:\/\/tts(?:[/?]|$)/i;

/** Long enough for any library's handle or a stream URL. */
const MAX_CONTENT_ID = 4096;

const PLAY_MEDIA_FIELDS = ["media_content_id", "media_content_type"] as const;

/**
 * Is this a content type a browse result carries? The empty string is one:
 * HEOS browse nodes carry `""`, and no Alexa command channel reads it.
 */
export function isBrowseContentType(type: string): boolean {
  if (type === "") return true;
  const lower = type.toLowerCase();
  return BROWSE_CONTENT_TYPES.has(lower) || BROWSE_MIME_TYPE.test(lower) || SPOTIFY_TYPE.test(lower);
}

/**
 * May a screen send media_player.play_media with this service_data? Only what
 * the browse view hands over: exactly `media_content_id` and
 * `media_content_type`, both strings, the id non-empty, the type one a browse
 * result carries (possibly empty) (`isBrowseContentType`), and not text-to-speech (the browse view
 * never builds a message).
 */
export function screenMayPlayMedia(serviceData: unknown): boolean {
  if (typeof serviceData !== "object" || serviceData === null || Array.isArray(serviceData)) return false;
  const keys = Object.keys(serviceData);
  if (keys.length !== PLAY_MEDIA_FIELDS.length || !PLAY_MEDIA_FIELDS.every((k) => keys.includes(k))) return false;
  const { media_content_id: id, media_content_type: type } = serviceData as Record<string, unknown>;
  if (typeof id !== "string" || typeof type !== "string") return false;
  if (id.trim() === "" || id.length > MAX_CONTENT_ID || TTS_SOURCE.test(id.trim())) return false;
  return isBrowseContentType(type);
}
