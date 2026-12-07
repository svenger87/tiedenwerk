import { test, expect } from "@playwright/test";
import { screenAttributes, stripPlacing } from "../src/lib/ha/strip-placing";

/**
 * `stripPlacing`: nothing that places a person or a thing leaves the server
 * on a screen's poll, whatever the integration calls it — the iOS companion
 * app's Title Case `Location`, a custom integration's `lat`/`lon`, an
 * altitude or a heading, a position nested one level down, or a bare
 * "lat,lon" string under an innocuous key.
 */

/** No digit of the stand-in coordinates survives, in any form. */
function expectNoCoordinates(result: unknown) {
  const text = JSON.stringify(result);
  for (const n of ["52.1", "52.5", "7.3", "13.4"]) expect(text, n).not.toContain(n);
}

const CASES: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
  [
    "the iOS app's Title Case Location, Locality kept",
    { friendly_name: "Phone", Location: [52.1, 7.3], Locality: "Town" },
    { friendly_name: "Phone", Locality: "Town" },
  ],
  ["Latitude / Longitude", { friendly_name: "X", Latitude: 52.1, Longitude: 7.3 }, { friendly_name: "X" }],
  ["lat / lon", { friendly_name: "X", lat: 52.1, lon: 7.3 }, { friendly_name: "X" }],
  ["lng / long", { friendly_name: "X", lat: 52.1, lng: 7.3, long: 7.3 }, { friendly_name: "X" }],
  [
    "altitude, vertical_accuracy, speed, course, heading",
    { friendly_name: "X", latitude: 52.1, longitude: 7.3, altitude: 52.1, vertical_accuracy: 7.3, speed: 7.3, course: 52.1, heading: 7.3 },
    { friendly_name: "X" },
  ],
  [
    "a nested position",
    { friendly_name: "X", data: { position: { lat: 52.1, lon: 7.3 }, label: "car" } },
    { friendly_name: "X", data: { label: "car" } },
  ],
  [
    "coordinates and gps keys at any case and spelling",
    { friendly_name: "X", coordinates: [52.1, 7.3], "GPS Accuracy": 7.3, home_latitude_deg: 52.1, geolocation: "52.1" },
    { friendly_name: "X" },
  ],
  ["a lat,lon string under an innocuous key", { friendly_name: "X", origin: "52.5,13.4" }, { friendly_name: "X" }],
  ["a lat, lon string with spaces", { friendly_name: "X", destination: " 52.5 , 13.4 " }, { friendly_name: "X" }],
  [
    "objects inside an array",
    { friendly_name: "X", stops: [{ name: "A", lat: 52.1, lon: 7.3 }, { name: "B", origin: "52.5,13.4" }] },
    { friendly_name: "X", stops: [{ name: "A" }, { name: "B" }] },
  ],
];

test.describe("stripPlacing", () => {
  for (const [name, input, expected] of CASES) {
    test(name, () => {
      const result = stripPlacing(input);
      expect(result).toEqual(expected);
      expectNoCoordinates(result);
    });
  }

  test("a light's brightness and colour stay exactly as they were", () => {
    const light = {
      friendly_name: "Kitchen",
      brightness: 200,
      color_mode: "hs",
      hs_color: [30.5, 70.2],
      rgb_color: [255, 180, 80],
      xy_color: [0.52, 0.41],
      color_temp_kelvin: 2700,
      supported_color_modes: ["hs", "color_temp"],
    };
    expect(stripPlacing(light)).toEqual(light);
  });

  test("ordinary numbers and number-ish strings are not mistaken for positions", () => {
    const sensor = { friendly_name: "Power", unit_of_measurement: "W", state_class: "measurement", version: "2024.12", range: "1.5-3.5" };
    expect(stripPlacing(sensor)).toEqual(sensor);
  });

  test("never changes its input: the snapshot is shared", () => {
    const input = { friendly_name: "X", Location: [52.1, 7.3], data: { position: { lat: 52.1, lon: 7.3 }, keep: 1 } };
    const before = JSON.stringify(input);
    stripPlacing(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  test("stops at a depth of four and drops what it did not read", () => {
    const deep = { a: { b: { c: { d: { e: { lat: 52.1, lon: 7.3 } } } } } };
    expectNoCoordinates(stripPlacing(deep));
  });
});

test.describe("screenAttributes", () => {
  for (const domain of ["person", "device_tracker", "zone", "geo_location"]) {
    test(`${domain} keeps its name and nothing else`, () => {
      expect(screenAttributes(domain, { friendly_name: "N", latitude: 52.1, longitude: 7.3, radius: 100, source: "gps" })).toEqual({ friendly_name: "N" });
    });
  }

  test("any other domain is stripped", () => {
    const result = screenAttributes("sensor", { friendly_name: "Phone", Location: [52.1, 7.3], Locality: "Town" });
    expect(result).toEqual({ friendly_name: "Phone", Locality: "Town" });
  });
});
