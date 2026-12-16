import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GAMES } from "../src/plugins/games/catalog";
import { isHiddenGamesValue, parseHiddenGames, shownGames, withGameShown } from "../src/plugins/games/visibility";

/**
 * Which games are on the shelf (discussion #282), as logic: the stored list
 * of switched-off games, read leniently and written strictly, and the wiring
 * that keeps a switched-off game out of the hub, the navigation and a direct
 * link, and the bell's own per-device switch.
 */

const SRC = join(__dirname, "..", "src");
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), "utf8");
const ALL = GAMES.map((g) => g.id);

test.describe("hidden games", () => {
  test("nothing stored, or anything unreadable, hides nothing", () => {
    for (const value of [undefined, null, {}, "jigsaw", 3, true]) {
      expect(parseHiddenGames(value), JSON.stringify(value)).toEqual([]);
    }
    expect(shownGames(parseHiddenGames(undefined)).map((g) => g.id)).toEqual(ALL);
  });

  test("unknown ids and repeats are dropped when read", () => {
    expect(parseHiddenGames(["sudoku", "chess", 7, "sudoku", "words"])).toEqual(["sudoku", "words"]);
  });

  test("only the puzzle: five switched off, the shelf keeps jigsaw", () => {
    let hidden: string[] = [];
    for (const id of ALL) if (id !== "jigsaw") hidden = withGameShown(hidden, id, false);
    expect(hidden).toEqual(ALL.filter((id) => id !== "jigsaw"));
    expect(shownGames(hidden).map((g) => g.id)).toEqual(["jigsaw"]);
    // Back on again, and the list stays in catalog order whatever the clicks.
    expect(withGameShown(hidden, "words", true)).toEqual(["minesweeper", "sudoku", "trivia", "solitaire"]);
    expect(withGameShown(["solitaire"], "jigsaw", false)).toEqual(["jigsaw", "solitaire"]);
    // Switching a shown game on, or a hidden one off, changes nothing.
    expect(withGameShown(["sudoku"], "sudoku", false)).toEqual(["sudoku"]);
    expect(withGameShown([], "sudoku", true)).toEqual([]);
  });

  test("the server takes known, distinct ids only", () => {
    expect(isHiddenGamesValue([])).toBe(true);
    expect(isHiddenGamesValue(ALL)).toBe(true);
    expect(isHiddenGamesValue(["sudoku", "sudoku"])).toBe(false);
    expect(isHiddenGamesValue(["chess"])).toBe(false);
    expect(isHiddenGamesValue({ hidden: ["sudoku"] })).toBe(false);
    expect(isHiddenGamesValue("sudoku")).toBe(false);
  });

  test("the setting is validated and behind the settings PIN", () => {
    const route = read("app", "api", "settings", "route.ts");
    expect(route).toMatch(/PIN_GUARDED_KEYS[^;]*SETTINGS_KEYS\.hiddenGames/);
    expect(route).toContain("key === SETTINGS_KEYS.hiddenGames && !isHiddenGamesValue(value)");
  });

  test("the hub, a game's page and the nav entry all read the choice", () => {
    expect(read("app", "games", "page.tsx")).toContain("shownGames(hidden)");
    const shell = read("plugins", "games", "shell.tsx");
    expect(shell).toContain("hidden.includes(gameId)");
    expect(shell).toContain('data-testid="game-hidden"');
    const manifest = read("plugins", "games", "index.ts");
    expect(manifest).toContain("ctx.ownDataCount !== 0");
    expect(manifest).toContain("useOwnDataCount: useShownGameCount");
  });
});

test.describe("notification bell switch", () => {
  test("the bell renders nothing when this device switched it off, and the list lives on in Settings", () => {
    const bell = read("components", "notifications", "notification-bell.tsx");
    expect(bell).toContain("if (wall || hidden) return null;");
    // The badge is drawn inside the bell, so no bell means no count.
    expect(bell.indexOf("notification-bell-count")).toBeGreaterThan(bell.indexOf("if (wall || hidden) return null;"));
    const settings = read("app", "settings", "notifications", "page.tsx");
    expect(settings).toContain("<NotificationOverviewSection />");
    expect(settings).toContain('id="overview"');
    // The switch is per device, stored beside the other navigation choices.
    expect(read("lib", "nav-visibility.ts")).toContain('"tiedenwerk.notification-bell-hidden"');
  });

  test("safety alarms and toasts do not go through the bell", () => {
    for (const file of [["components", "home-assistant", "safety-banner.tsx"]]) {
      expect(read(...file)).not.toContain("useNotificationBellHidden");
    }
    const uses = ["components/notifications/notification-bell.tsx", "app/settings/navigation/page.tsx"];
    for (const file of uses) expect(read(...file.split("/"))).toMatch(/useNotificationBellHidden|setNotificationBellHidden/);
  });
});
