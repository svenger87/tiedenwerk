import { expect, test } from "@playwright/test";
import { establishSession } from "./session";

const code = process.env.FAMILY_CODE;
test.skip(!code, "Needs a family session");
test.use({ serviceWorkers: "block", locale: "de-DE", viewport: { width: 320, height: 844 } });

test("a failed add keeps the player selected for a retry, success clears it", async ({ page }) => {
  await establishSession(page, code!, "player-settings");
  const entity = {
    entity_id: "media_player.study",
    domain: "media_player",
    attributes: { friendly_name: "Lautsprecher im Arbeitszimmer unter dem Dach" },
  };
  await page.route("**/api/homeassistant?*", route =>
    route.fulfill({ json: { url: "https://example.invalid", access_token: "__secret__" } }));
  await page.route("**/api/homeassistant/states?*", route =>
    route.fulfill({ json: { entities: [entity] } }));
  await page.route("**/api/media-players/music-assistant", route => route.fulfill({ json: { url: "" } }));
  await page.route("**/api/media-players?*", route => route.fulfill({ json: { players: [] } }));
  const submitted: string[] = [];
  await page.route("**/api/media-players", route => {
    const player = route.request().postDataJSON();
    submitted.push(player.config.entity_id);
    return submitted.length === 1
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { player } });
  });
  await page.goto("/settings/media-players");
  const picker = page.locator("main select");
  await picker.selectOption(entity.entity_id);
  const add = page.locator("main").getByRole("button", { name: "Gerät hinzufügen" });
  await add.click();
  await expect.poll(() => submitted.length).toBe(1);
  await expect(add).toBeEnabled();
  await expect(picker).toHaveValue(entity.entity_id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await add.click();
  await expect(picker).toHaveValue("");
  await expect(add).toBeDisabled();
  expect(submitted).toEqual([entity.entity_id, entity.entity_id]);
});
