# Vehicles

The Vehicles page (`/vehicles`) shows every car your household has set up through Home Assistant: battery level, charging, range, and, if the car reports them, climate, lock, doors and windows, tyres, where it is and its charging history. It supports multiple vehicles: the page tabs through them, and the Home widget rotates through them every 8 seconds.

Every car gets the same card and the same settings form, whatever the make. Anything Home Assistant can reach works: Tesla Fleet, VW We Connect, BMW Connected Drive, Polestar, Hyundai / Kia, OBD2 dongles and others. Every field is optional, and the card shows what you fill in. A reading Home Assistant doesn't have is a dash, never a guess, and the location is the name of the zone ("Home"), never coordinates.

---

## Migrating from the legacy Tesla page

If you were running Tiedenwerk before v1.0.12, you had a `/tesla` page and a `/settings/tesla` settings page. Both now redirect (HTTP 308) to the new pages. Your existing Tesla configuration was migrated to the vehicles list automatically, and every stored configuration, including the old ones, is still read: nothing needs entering again. After the upgrade, visit `/settings/vehicles` and you should see your Tesla listed with its entities intact.

---

## Adding a vehicle

1. Go to `/settings/vehicles` (or follow the link from the main Settings page under Integrations).
2. Tap **Add vehicle**.
3. Choose a vehicle type (Tesla or Generic EV; the form is the same).
4. Enter a nickname (e.g. "Model Y" or "Mia's e-tron").
5. Pick an accent color, used to tint the vehicle's card.
6. Tap **Add vehicle** to create it, then pick its entities on the next screen.

You can add as many vehicles as you have Home Assistant entities for.

---

## The settings form

Pick the Home Assistant entities for this car in sections. The suggestions narrow to this car once you have chosen the first entity, and each field has a short line saying what it wants.

| Section | Fields |
|---|---|
| **Battery & charging** | Battery level, Range, Charging rate, Charging power, Charging state, **Plugged in**, Charge limit, Full at, Energy added, **Charging switch** |
| **Climate** | Inside temperature, Outside temperature, Climate |
| **Lock, doors & windows** | Lock, Doors, Windows, Boot, Front boot |
| **Tyre pressure** | The four wheels, and the unit to show them in (default: as the sensor reports) |
| **Odometer, location & state** | Odometer, Location (a device tracker or a person), Vehicle state |
| **Control** | *Allow control from Tiedenwerk* |
| **Where it shows** | *Show on screensaver* |
| **Charging cost** | Price per kWh and currency |

Battery level is what makes the widget worth showing; everything else is optional. The charging cost appears on the card only when you enter a price per kWh.

---

## Controlling a car

Lock, climate and charging controls on the car's card are **off for every car until you switch them on**: *Allow control from Tiedenwerk* in that car's settings. It is per car. When it is on, the controls work from every screen of the household and from an assistant, and unlocking still asks first.

It is enforced, not just hidden. Tiedenwerk refuses a command to a car whose control is off, whichever screen or assistant sends it. It also refuses a command aimed at "everything", a whole area or a group while any car has control off, since that would reach the car too. A refusal tells you which car and where the switch is. A home charger or a home battery is not a car and is not affected.

Changing the switch, a controlled entity, or deleting such a car **needs the settings PIN**. The form asks for it in a small window over the page and keeps what you typed; cancel it and the form says the change was not saved.

---

## Plug-in reminder

A hint, off until you switch it on in **Settings → Hints**: from an evening hour you choose (17 to 23, 20 to start with), it reminds you of a car whose charge is below a level you choose (50 % to start with) and that isn't plugged in. It stays quiet when the car doesn't say whether it is plugged in, so fill in **Plugged in** (or a charging state). See [Home Assistant → Hints](Home-Assistant#hints-from-home-assistant).

---

## On Home and the screensaver

- The device menu on Home has a cars line ("Model Y · 64 % · charging") that opens the car's page. A household with cars but no devices gets the menu with only that line.
- The Home vehicles widget and the screensaver show each car you ticked *Show on screensaver* for, with its own name, range unit and charging power.

---

## Good to know

Home Assistant integrations that feed a car well:

- **Tesla** — the [Tesla Fleet integration](https://www.home-assistant.io/integrations/tesla_fleet/), core
- **VW We Connect** — `volkswagen_we_connect_id` (HACS or core)
- **BMW Connected Drive** — `bmw_connected_drive`, core
- **Polestar** — `polestar_api` (HACS)
- **Hyundai / Kia** — `hyundai_kia_connect` (HACS)
- **OBD2 dongles** — expose battery voltage; pair with a smart charger integration for the charging state

---

## Adding a vendor

Every car is drawn by the same card and filled in with the same form, so a vendor no longer brings a layout of its own. For most cars, **Generic EV** is the answer: pick the entities your car's integration provides, and nothing needs writing.

A vendor still decides four small things: its name and icon in the vendor picker, the settings a new car starts with, the picture shown when you haven't uploaded one, and a word that entity ids of its integration tend to contain, so the entity picker suggests them first. The Tesla and Generic EV drivers are the two examples to copy (`webapp/src/plugins/vehicles/drivers/`). A new vendor also needs its name added to the allowed vendors in the database (a small migration), to the TypeScript types, to the driver list in `registry.ts`, and its picker label and description in every language file. The `i18n bundles` check fails a pull request if the languages don't match, and a brand name may appear only in the driver names, not in other strings.

Check with `npm run lint` and `npx tsc --noEmit` from `webapp/`, then open a pull request against `main` of `github.com/svenger87/tiedenwerk` and say which Home Assistant integration you tested against. Your code has to be your own, contributed under the terms in [CONTRIBUTING.md](https://github.com/svenger87/tiedenwerk/blob/main/CONTRIBUTING.md#licensing-of-contributions). If you want to talk it over first, open a [GitHub Discussion](https://github.com/svenger87/tiedenwerk/discussions).
