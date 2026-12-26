import { test, expect } from "@playwright/test";
import { desktopAppVersion, missedDesktopRelease, withDesktopAppVersion } from "../src/lib/desktop-app-version";

/** The desktop app's version, carried in a device row's user agent. */

const ENGINE = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

test("the version goes behind the engine's user agent and comes back out", () => {
  const stored = withDesktopAppVersion(ENGINE, "1.52.0-rc.8");
  expect(stored).toBe(`${ENGINE} TiedenwerkDesktop/1.52.0-rc.8`);
  expect(desktopAppVersion(stored)).toBe("1.52.0-rc.8");
  // An update replaces it.
  expect(withDesktopAppVersion(stored, "1.52.0")).toBe(`${ENGINE} TiedenwerkDesktop/1.52.0`);
});

test("a browser has none", () => {
  for (const agent of [ENGINE, "", null, undefined, `${ENGINE} TiedenwerkDesktop/`, `TiedenwerkDesktop/1.0 ${ENGINE}`]) {
    expect(desktopAppVersion(agent)).toBeNull();
  }
});

test("a release is missed only when it is newer than the app", () => {
  expect(missedDesktopRelease("1.51.0", "v1.52.0")).toBe("1.52.0");
  expect(missedDesktopRelease("1.52.0-rc.8", "v1.52.0")).toBe("1.52.0");
  expect(missedDesktopRelease("1.52.0", "v1.52.0")).toBeNull();
  // A release candidate installed by hand, ahead of the stable release.
  expect(missedDesktopRelease("1.53.0-rc.1", "v1.52.0")).toBeNull();
  // GitHub could not be asked.
  expect(missedDesktopRelease("1.51.0", null)).toBeNull();
});
