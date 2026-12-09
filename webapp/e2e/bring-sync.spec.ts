import { test, expect } from "@playwright/test";
import {
  liveBringSyncDeps,
  planBringSync,
  syncBringFamily,
  type BringSyncDeps,
  type BringSyncPatch,
  type RowContent,
  type SyncShoppingRow,
} from "../src/lib/bring-sync";
import { BringAuthError, getBringList, removeBringListItem, addBringListItem, type BringListItem, type ServerBringSettings } from "../src/lib/bring-server";
import { renameUnlinks, UNLINKED } from "../src/lib/shopping-list";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (...parts: string[]) => readFileSync(join(__dirname, "..", ...parts), "utf8");

/**
 * #407: Bring! sync only pushed. Items added in the Bring! app never reached
 * Tiedenwerk's shopping list, and items bought there stayed open. The plan
 * below is the reconcile, as a pure function of the two lists; the network
 * and the database are injected, so none of this needs either.
 */

let seq = 0;
const row = (over: Partial<SyncShoppingRow>): SyncShoppingRow => ({
  id: `row-${++seq}`,
  name: "",
  checked: false,
  bring_item_id: null,
  bring_checked: null,
  quantity: null,
  unit: null,
  ...over,
});
const item = (name: string, specification = ""): BringListItem => ({ name, specification });
const patchOf = (plan: ReturnType<typeof planBringSync>, id: string) =>
  plan.updates.find((u) => u.id === id)?.patch;

test.describe("Bring! → Tiedenwerk", () => {
  test("an item added in the Bring! app appears on the shopping list", () => {
    const plan = planBringSync({ purchase: [item("Milch"), item("Äpfel", "1 kg")], rows: [], push: true });
    expect(plan.inserts).toEqual([
      { name: "Milch", bring_item_id: "Milch", bring_spec: "", quantity: null, unit: null, notes: null },
      { name: "Äpfel", bring_item_id: "Äpfel", bring_spec: "1 kg", quantity: 1, unit: "kg", notes: null },
    ]);
    expect(plan.bringAdd).toEqual([]);
    expect(plan.bringRemove).toEqual([]);
  });

  test("a specification that is not an amount is kept as a note", () => {
    const plan = planBringSync({ purchase: [item("Brot", "vom Bäcker")], rows: [], push: true });
    expect(plan.inserts[0]).toMatchObject({ quantity: null, unit: null, notes: "vom Bäcker" });
  });

  test("it is shown in the family's language but keeps the Bring! key", () => {
    const plan = planBringSync({
      purchase: [item("Milch")],
      rows: [],
      translations: new Map([["Milch", "Milk"]]),
      push: true,
    });
    expect(plan.inserts[0]).toMatchObject({ name: "Milk", bring_item_id: "Milch" });
  });

  test("an item bought in the Bring! app is ticked off", () => {
    const milk = row({ name: "Milk", bring_item_id: "Milch", bring_checked: false });
    const plan = planBringSync({ purchase: [], rows: [milk], push: true });
    expect(patchOf(plan, milk.id)).toEqual({ checked: true, bring_checked: true });
    expect(plan.bringAdd).toEqual([]);
  });

  test("a bought item put back on the list in the app comes back, once", () => {
    const old = row({ name: "Milch", checked: true, bring_item_id: "Milch", bring_checked: true });
    const latest = row({ name: "Milch", checked: true, bring_item_id: "Milch", bring_checked: true });
    const plan = planBringSync({ purchase: [item("Milch")], rows: [old, latest], push: true });
    expect(patchOf(plan, latest.id)).toEqual({ checked: false, bring_checked: false });
    expect(patchOf(plan, old.id)).toBeUndefined();
    expect(plan.inserts).toEqual([]);
  });

  test("nothing changes when both sides agree", () => {
    const plan = planBringSync({
      purchase: [item("Milch")],
      rows: [
        row({ name: "Milch", bring_item_id: "Milch", bring_checked: false }),
        row({ name: "Brot", checked: true, bring_item_id: "Brot", bring_checked: true }),
      ],
      push: true,
    });
    expect(plan).toEqual({ inserts: [], bringAdd: [], bringRemove: [], updates: [] });
  });

  test("an item already on both lists is linked rather than added twice", () => {
    const milk = row({ name: "milch" });
    const plan = planBringSync({ purchase: [item("Milch")], rows: [milk], push: true });
    expect(plan.inserts).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milch", bring_checked: false });
  });

  test("a Tiedenwerk item in the family's language matches its Bring! key", () => {
    const milk = row({ name: "Milk" });
    const plan = planBringSync({
      purchase: [item("Milch")],
      rows: [milk],
      translations: new Map([["Milch", "Milk"]]),
      push: true,
    });
    expect(plan.inserts).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milch", bring_checked: false });
  });

  test("an item pushed under its translated name is the same item, not a second one", () => {
    // The shopping page pushes what was typed, "Milk", which Bring! keeps as
    // a custom item next to the catalogue's "Milch".
    const milk = row({ name: "Milk" });
    const plan = planBringSync({
      purchase: [item("Milk")],
      rows: [milk],
      translations: new Map([["Milch", "Milk"]]),
      push: true,
    });
    expect(plan.inserts).toEqual([]);
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milk", bring_checked: false });
  });
});

test.describe("Tiedenwerk → Bring!", () => {
  test("an item that never reached Bring! is pushed, under its Bring! key", () => {
    const milk = row({ name: "Milk", quantity: 2, unit: "l" });
    const plan = planBringSync({
      purchase: [],
      rows: [milk],
      translations: new Map([["Milch", "Milk"]]),
      push: true,
    });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "2 l" }]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milch", bring_checked: false });
  });

  test("a tick from any screen is sent to Bring!, not undone", () => {
    // Ticked in the shop mode or by an assistant: Bring! was never told.
    const milk = row({ name: "Milch", checked: true, bring_item_id: "Milch", bring_checked: false });
    const plan = planBringSync({ purchase: [item("Milch")], rows: [milk], push: true });
    expect(plan.bringRemove).toEqual(["Milch"]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_checked: true });
  });

  test("an untick in Tiedenwerk puts the item back on Bring!", () => {
    const milk = row({ name: "Milch", checked: false, bring_item_id: "Milch", bring_checked: true });
    const plan = planBringSync({ purchase: [], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: undefined }]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_checked: false });
  });

  test("an open item deleted in Tiedenwerk is taken off Bring!, not read back in", () => {
    const plan = planBringSync({ purchase: [item("Milch")], rows: [], removed: ["Milch"], push: true });
    expect(plan.inserts).toEqual([]);
    expect(plan.bringRemove).toEqual(["Milch"]);
  });

  test("a deletion does not bring an older ticked copy back", () => {
    const old = row({ name: "Milch", checked: true, bring_item_id: "Milch", bring_checked: true });
    const plan = planBringSync({ purchase: [item("Milch")], rows: [old], removed: ["Milch"], push: true });
    expect(plan.bringRemove).toEqual(["Milch"]);
    expect(patchOf(plan, old.id)).toBeUndefined();
  });
});

test.describe("two-way sync off: Tiedenwerk mirrors Bring!", () => {
  test("nothing is pushed, and Bring! wins a disagreement", () => {
    const local = row({ name: "Tiedenwerk only" });
    const ticked = row({ name: "Milch", checked: true, bring_item_id: "Milch", bring_checked: false });
    const plan = planBringSync({ purchase: [item("Milch")], rows: [local, ticked], removed: ["Brot"], push: false });
    expect(plan.bringAdd).toEqual([]);
    expect(plan.bringRemove).toEqual([]);
    expect(patchOf(plan, local.id)).toBeUndefined();
    expect(patchOf(plan, ticked.id)).toEqual({ checked: false });
  });
});

test.describe("amounts and notes, both ways", () => {
  // An amount or a note changed after an item was on both lists never reached
  // Bring!: the plan only ever compared ticks. `bring_spec` is the
  // specification last agreed with Bring!, so the side that differs from it is
  // the side that changed. A row read without it (undefined) is not compared.
  const linked = (over: Partial<SyncShoppingRow>) =>
    row({ name: "Milch", bring_item_id: "Milch", bring_checked: false, bring_spec: "1 L", quantity: 1, unit: "L", notes: null, ...over });

  test("an amount changed in Tiedenwerk is sent to Bring!", () => {
    const milk = linked({ quantity: 3 });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "3 L" }]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_spec: "3 L" });
  });

  test("a note changed in Tiedenwerk is sent to Bring! with the amount", () => {
    const milk = linked({ notes: "fettarm" });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "1 L, fettarm" }]);
  });

  test("an amount changed in the Bring! app comes into Tiedenwerk", () => {
    const milk = linked({});
    const plan = planBringSync({ purchase: [item("Milch", "2 L, laktosefrei")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ quantity: 2, notes: "laktosefrei", bring_spec: "2 L, laktosefrei" });
  });

  test("the same amount written differently is not a change", () => {
    const milk = linked({ quantity: 1, unit: "kg", bring_spec: "1kg" });
    const plan = planBringSync({ purchase: [item("Milch", "1 kg")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toBeUndefined();
  });

  // Nothing agreed yet (bring_spec NULL) is every item linked before
  // migration 127. Amounts and notes written in the Bring! app were never
  // pulled until now, so the first sync after the upgrade must keep them.
  test("after the upgrade, a linked item with no amount here keeps Bring!'s and takes it over", () => {
    const milk = linked({ quantity: null, unit: null, notes: null, bring_spec: null });
    const plan = planBringSync({ purchase: [item("Milch", "2 L, fettarm")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ quantity: 2, unit: "L", notes: "fettarm", bring_spec: "2 L, fettarm" });
  });

  test("after the upgrade, Bring!'s differing amount is taken, not overwritten", () => {
    const milk = linked({ quantity: 3, bring_spec: null });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ quantity: 1, bring_spec: "1 L" });
  });

  test("after the upgrade, an amount only Tiedenwerk has is sent: Bring! has nothing to lose", () => {
    const milk = linked({ quantity: 3, bring_spec: null });
    const plan = planBringSync({ purchase: [item("Milch", "")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "3 L" }]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_spec: "3 L" });
  });

  test("an item being linked now sends the amount just typed to the Bring! item it meets", () => {
    const milk = row({ name: "Milch", quantity: 3, unit: "L", notes: null, bring_spec: null });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "3 L" }]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milch", bring_checked: false, bring_spec: "3 L" });
  });

  test("an item being linked now with no amount takes Bring!'s instead of blanking it", () => {
    const milk = row({ name: "Milch", quantity: null, unit: null, notes: null, bring_spec: null });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milch", bring_checked: false, quantity: 1, unit: "L", bring_spec: "1 L" });
  });

  test("a patch that writes an amount carries the row as it was read, so a later edit wins", () => {
    const milk = linked({ quantity: 1, notes: "bio" , bring_spec: "1 L, bio" });
    const plan = planBringSync({ purchase: [item("Milch", "2 L, bio")], rows: [milk], push: true });
    const entry = plan.updates.find((u) => u.id === milk.id);
    expect(entry?.patch).toEqual({ quantity: 2, bring_spec: "2 L, bio" });
    expect(entry?.ifUnchanged).toEqual({ quantity: 1, unit: "L", notes: "bio", bring_spec: "1 L, bio" });
    // A tick-only patch has nothing to guard.
    const ticked = row({ name: "Brot", bring_item_id: "Brot", bring_checked: false, checked: true });
    const tickPlan = planBringSync({ purchase: [], rows: [ticked], push: true });
    expect(tickPlan.updates.find((u) => u.id === ticked.id)?.ifUnchanged).toBeUndefined();
  });

  test("with two-way sync off, Bring!'s amount wins", () => {
    const milk = linked({ quantity: 3 });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: false });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ quantity: 1 });
  });

  test("agreeing sides record what they agreed on", () => {
    const milk = linked({ bring_spec: null });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_spec: "1 L" });
  });

  test("an item pushed for the first time records the specification it was sent with", () => {
    const milk = row({ name: "Milch", quantity: 2, unit: "L", notes: "fettarm", bring_spec: null });
    const plan = planBringSync({ purchase: [], rows: [milk], push: true });
    expect(plan.bringAdd).toEqual([{ name: "Milch", specification: "2 L, fettarm" }]);
    expect(patchOf(plan, milk.id)).toEqual({ bring_item_id: "Milch", bring_checked: false, bring_spec: "2 L, fettarm" });
  });

  test("a new Bring! item reads an amount and a note from one specification", () => {
    const plan = planBringSync({ purchase: [item("Käse", "400 g, am Stück")], rows: [], push: true });
    expect(plan.inserts[0]).toMatchObject({ quantity: 400, unit: "g", notes: "am Stück", bring_spec: "400 g, am Stück" });
  });

  test("a decimal comma is part of the amount, not a note", () => {
    const plan = planBringSync({ purchase: [item("Käse", "1,5 kg")], rows: [], push: true });
    expect(plan.inserts[0]).toMatchObject({ quantity: 1.5, unit: "kg", notes: null });
  });
});

test.describe("renaming a linked item", () => {
  // The sheet can rename. A linked row is tied to its Bring! item by key, so
  // the save unlinks an open renamed row (renameUnlinks), the database
  // records the old key as removed (migration 128), and the sync then treats
  // it like a delete plus a new item.
  test("the save unlinks an open linked item whose name really changed", () => {
    const milk = { name: "Milch", checked: false, bring_item_id: "Milch" };
    expect(renameUnlinks(milk, "Hafermilch")).toBe(true);
    expect(renameUnlinks(milk, "  milch ")).toBe(false);
    expect(renameUnlinks(milk, undefined)).toBe(false);
    expect(renameUnlinks({ ...milk, checked: true }, "Hafermilch")).toBe(false);
    expect(renameUnlinks({ ...milk, bring_item_id: null }, "Hafermilch")).toBe(false);
    // Two-way sync off: Bring! would never hear of the removal and read
    // "Milch" back in beside "Hafermilch"; the rename stays local instead.
    expect(renameUnlinks(milk, "Hafermilch", false)).toBe(false);
    expect(UNLINKED).toEqual({ bring_item_id: null, bring_checked: null, bring_list_id: null, bring_spec: null });
  });

  test("the next sync takes the old name off Bring! and puts the new one on, with its amount", () => {
    // "Milch", 1 L, linked and agreed; renamed to "Hafermilch" in the sheet.
    const before = row({ name: "Milch", bring_item_id: "Milch", bring_checked: false, bring_spec: "1 L", quantity: 1, unit: "L", notes: null });
    const renamed = { ...before, name: "Hafermilch", ...UNLINKED };
    const plan = planBringSync({
      purchase: [item("Milch", "1 L")],
      rows: [renamed],
      removed: ["Milch"], // what the unlink trigger recorded
      push: true,
    });
    expect(plan.bringRemove).toEqual(["Milch"]);
    expect(plan.bringAdd).toEqual([{ name: "Hafermilch", specification: "1 L" }]);
    expect(plan.inserts).toEqual([]); // "Milch" does not come back as a Bring! add
    expect(patchOf(plan, renamed.id)).toEqual({ bring_item_id: "Hafermilch", bring_checked: false, bring_spec: "1 L" });

    // Without the unlink, the rename never reached Bring!: the old behaviour.
    const stale = planBringSync({ purchase: [item("Milch", "1 L")], rows: [{ ...before, name: "Hafermilch" }], push: true });
    expect(stale.bringAdd).toEqual([]);
    expect(stale.bringRemove).toEqual([]);
  });

  test("with two-way sync off, a renamed item stays linked and Bring!'s item is not read in twice", () => {
    const renamed = row({ name: "Hafermilch", bring_item_id: "Milch", bring_checked: false, bring_spec: "1 L", quantity: 1, unit: "L", notes: null });
    const plan = planBringSync({ purchase: [item("Milch", "1 L")], rows: [renamed], push: false });
    expect(plan.inserts).toEqual([]);
    expect(plan.bringAdd).toEqual([]);
    expect(plan.bringRemove).toEqual([]);
  });

  test("the unlink is recorded by a trigger on the update, for open items only", () => {
    const sql = read("docker", "migrations/128_bring_removal_on_unlink.sql");
    expect(sql).toContain("AFTER UPDATE OF bring_item_id ON public.shopping_items");
    expect(sql).toContain("WHEN (OLD.bring_item_id IS NOT NULL AND NEW.bring_item_id IS NULL AND OLD.checked IS NOT TRUE)");
    expect(sql).toContain("EXECUTE FUNCTION public.record_bring_removal()");
    const actions = read("src", "components", "shopping", "use-shopping-actions.ts");
    expect(actions).toMatch(/if \(renameUnlinks\(item, patch\.name, twoWay\)\) \{\s*\/\/[^\n]*\n\s*Object\.assign\(update, UNLINKED\);/);
    expect(actions).toMatch(/const twoWay = bringSettings\?\.twoWaySync !== false;/);
  });
});

test.describe("applying a plan", () => {
  function fakeDeps(over: {
    settings?: ServerBringSettings | null;
    purchase?: BringListItem[];
    rows?: SyncShoppingRow[];
    removals?: { id: number; bring_item_id: string; bring_list_id?: string | null }[];
    failAdd?: boolean;
  }) {
    const calls = {
      adds: [] as string[],
      removes: [] as string[],
      inserts: [] as unknown[],
      updates: [] as { id: string; patch: BringSyncPatch }[],
      cleared: [] as number[],
    };
    const deps: BringSyncDeps = {
      loadSettings: async () =>
        over.settings === undefined
          ? { credentials: { accessToken: "token" }, selectedListId: "list-1" }
          : over.settings,
      withAccess: async (_familyId, settings, call) => {
        if (!settings?.credentials?.accessToken) throw new BringAuthError();
        return call(settings.credentials.accessToken);
      },
      getList: async ({ listId }) => ({ uuid: listId, purchase: over.purchase ?? [], recently: [] }),
      add: async ({ itemName }) => {
        if (over.failAdd) throw new Error("Bring! is down");
        calls.adds.push(itemName);
      },
      remove: async ({ itemName }) => {
        calls.removes.push(itemName);
      },
      translations: async () => new Map(),
      category: async () => "milchprodukte",
      rows: async () => over.rows ?? [],
      removals: async () => over.removals ?? [],
      clearRemovals: async (_familyId, ids) => {
        calls.cleared.push(...ids);
      },
      insert: async (_familyId, rows) => {
        calls.inserts.push(...rows);
      },
      update: async (_familyId, id, patch) => {
        calls.updates.push({ id, patch });
      },
    };
    return { deps, calls };
  }

  test("not connected or no list: nothing happens", async () => {
    expect(await syncBringFamily("fam-a", fakeDeps({ settings: null }).deps)).toEqual({
      status: "skipped",
      reason: "not_connected",
    });
    expect(
      await syncBringFamily("fam-b", fakeDeps({ settings: { credentials: { accessToken: "t" }, selectedListId: null } }).deps),
    ).toEqual({ status: "skipped", reason: "no_list" });
  });

  test("new Bring! items are inserted with a category, removals cleared", async () => {
    const { deps, calls } = fakeDeps({
      purchase: [item("Milch")],
      removals: [{ id: 7, bring_item_id: "Brot" }],
    });
    const outcome = await syncBringFamily("fam-c", deps);
    expect(outcome).toEqual({ status: "synced", added: 1, updated: 0, pushed: 0, removed: 0 });
    expect(calls.inserts).toEqual([
      { name: "Milch", bring_item_id: "Milch", bring_spec: "", quantity: null, unit: null, notes: null, category: "milchprodukte", bring_list_id: "list-1" },
    ]);
    expect(calls.cleared).toEqual([7]);
  });

  test("an edit saved while the sync talks to Bring! wins over the sync's older read", async () => {
    // Read: Milch 1 L, agreed "1 L". Bring! says "2 L". While the sync waits
    // for Bring!, the item sheet saves 5 L. The pull of "2 L" must not land on
    // top of it — and the next sync must send the 5 L.
    const read = row({ name: "Milch", bring_item_id: "Milch", bring_checked: false, bring_list_id: "list-1", bring_spec: "1 L", quantity: 1, unit: "L", notes: null });
    const db = new Map<string, SyncShoppingRow>([[read.id, { ...read }]]);
    const applied: BringSyncPatch[] = [];
    let editDuringSync = true;
    const { deps, calls } = fakeDeps({ purchase: [item("Milch", "2 L")] });
    deps.rows = async () => [...db.values()].map((r) => ({ ...r }));
    const getList = deps.getList;
    deps.getList = async (args) => {
      const list = await getList(args); // the rows are read meanwhile
      if (editDuringSync) db.set(read.id, { ...db.get(read.id)!, quantity: 5 }); // the sheet's save lands now
      return list;
    };
    // The database's side of `ifUnchanged`: no row matches, nothing is written.
    deps.update = async (_familyId, id, patch, ifUnchanged?: RowContent) => {
      const current = db.get(id)!;
      if (ifUnchanged && (Object.keys(ifUnchanged) as (keyof RowContent)[]).some((k) => (current[k] ?? null) !== ifUnchanged[k])) return;
      applied.push(patch);
      db.set(id, { ...current, ...patch } as SyncShoppingRow);
    };
    await syncBringFamily("fam-race", deps);
    expect(applied).toEqual([]);
    expect(db.get(read.id)).toMatchObject({ quantity: 5, bring_spec: "1 L" });

    // Next sync: 5 L differs from what was agreed, so it is sent to Bring!.
    editDuringSync = false;
    calls.adds.length = 0;
    const addSpecs: (string | undefined)[] = [];
    const add = deps.add;
    deps.add = async (args) => {
      addSpecs.push(args.specification);
      return add(args);
    };
    await syncBringFamily("fam-race", deps);
    expect(addSpecs).toEqual(["5 L"]);
    expect(db.get(read.id)).toMatchObject({ quantity: 5, bring_spec: "5 L" });
  });

  test("the real database write applies the guard as filters: a changed row is not touched", async () => {
    // liveBringSyncDeps.update against a stand-in for the database client that
    // behaves like PostgREST: an UPDATE touches the rows matching every filter
    // (eq: equal, is null: null). The test above fakes the guard itself; this
    // one runs the production update, so dropping its filters goes red.
    type Stored = Record<string, unknown>;
    const table: Stored[] = [];
    const client = {
      from: () => ({
        update(patch: Stored) {
          const filters: [string, "eq" | "is", unknown][] = [];
          const query = {
            eq(column: string, value: unknown) {
              filters.push([column, "eq", value]);
              return query;
            },
            is(column: string, value: unknown) {
              filters.push([column, "is", value]);
              return query;
            },
            then(resolve: (r: { error: null; count: number }) => void) {
              const hits = table.filter((r) =>
                filters.every(([c, op, v]) => (op === "is" ? (r[c] ?? null) === v : r[c] === v)),
              );
              for (const r of hits) Object.assign(r, patch);
              resolve({ error: null, count: hits.length });
            },
          };
          return query;
        },
      }),
    };
    const update = liveBringSyncDeps(client as never).update;
    const asRead: RowContent = { quantity: 1, unit: "L", notes: null, bring_spec: "1 L" };

    // Edited meanwhile (5 L): the pull of "2 L" must not land.
    table.push({ id: "r1", family_id: "fam", quantity: 5, unit: "L", notes: null, bring_spec: "1 L" });
    await update("fam", "r1", { quantity: 2, bring_spec: "2 L" }, asRead);
    expect(table[0]).toMatchObject({ quantity: 5, bring_spec: "1 L" });

    // Unchanged since the read: it lands, null note matched with `is`.
    table.push({ id: "r2", family_id: "fam", quantity: 1, unit: "L", notes: null, bring_spec: "1 L" });
    await update("fam", "r2", { quantity: 2, bring_spec: "2 L" }, asRead);
    expect(table[1]).toMatchObject({ quantity: 2, bring_spec: "2 L" });

    // No guard (a tick): written by id and family alone.
    await update("fam", "r1", { checked: true });
    expect(table[0]).toMatchObject({ checked: true, quantity: 5 });
  });

  test("a failed push changes no row, so the next sync tries again", async () => {
    const { deps, calls } = fakeDeps({ rows: [row({ name: "Brot" })], failAdd: true });
    await expect(syncBringFamily("fam-d", deps)).rejects.toThrow("Bring! is down");
    expect(calls.updates).toEqual([]);
  });

  test("an item gone from the same list was bought there and is ticked off", async () => {
    const milk = row({ name: "Milch", bring_item_id: "Milch", bring_checked: false, bring_list_id: "list-1" });
    const { deps, calls } = fakeDeps({ rows: [milk], settings: { credentials: { accessToken: "t" }, selectedListId: "list-1", twoWaySync: false } });
    await syncBringFamily("fam-f", deps);
    expect(calls.updates).toEqual([{ id: milk.id, patch: { checked: true, bring_checked: true } }]);
  });

  test("after switching to another Bring! list, nothing is ticked off for not being on it", async () => {
    // Linked to the old list; the new one is empty. One-way: left alone.
    const rows = [
      row({ name: "Milch", bring_item_id: "Milch", bring_checked: false, bring_list_id: "list-old" }),
      row({ name: "Brot", bring_item_id: "Brot", bring_checked: false, bring_list_id: null }),
    ];
    const oneWay = fakeDeps({ rows, settings: { credentials: { accessToken: "t" }, selectedListId: "list-1", twoWaySync: false } });
    await syncBringFamily("fam-g", oneWay.deps);
    expect(oneWay.calls.updates).toEqual([]);

    // Two-way: they go onto the new list and are linked to it.
    const twoWay = fakeDeps({ rows });
    await syncBringFamily("fam-h", twoWay.deps);
    expect(twoWay.calls.adds.sort()).toEqual(["Brot", "Milch"]);
    for (const update of twoWay.calls.updates) {
      expect(update.patch).toEqual({ bring_item_id: expect.any(String), bring_checked: false, bring_list_id: "list-1" });
    }
    expect(twoWay.calls.updates).toHaveLength(2);
  });

  test("a deletion recorded against another list is not taken off this one", async () => {
    const ticked = row({ name: "Milch", checked: true, bring_item_id: "Milch", bring_checked: true, bring_list_id: "list-1" });
    const { deps, calls } = fakeDeps({
      purchase: [item("Milch")],
      rows: [ticked],
      removals: [{ id: 9, bring_item_id: "Milch", bring_list_id: "list-old" }],
    });
    await syncBringFamily("fam-i", deps);
    expect(calls.removes).toEqual([]);
    expect(calls.cleared).toEqual([9]);
  });

  test("two syncs of one family run one after the other", async () => {
    let concurrent = 0;
    let peak = 0;
    const { deps } = fakeDeps({ purchase: [item("Milch")] });
    const slowRows = deps.rows;
    deps.rows = async (familyId) => {
      concurrent++;
      peak = Math.max(peak, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 20));
      concurrent--;
      return slowRows(familyId);
    };
    await Promise.all([syncBringFamily("fam-e", deps), syncBringFamily("fam-e", deps)]);
    expect(peak).toBe(1);
  });
});

test.describe("list ids", () => {
  test("a list id that is not a Bring! id is refused before any request", async () => {
    // The routes take listId from the request and it goes into the URL path.
    for (const listId of ["../bringusers/x/lists", "a/b", "", "id?x=1"]) {
      await expect(getBringList({ accessToken: "t", listId })).rejects.toThrow("Invalid Bring! list id");
      await expect(removeBringListItem({ accessToken: "t", listId, itemName: "Milch" })).rejects.toThrow("Invalid Bring! list id");
      await expect(addBringListItem({ accessToken: "t", listId, itemName: "Milch" })).rejects.toThrow("Invalid Bring! list id");
    }
  });
});

test.describe("wiring", () => {

  test("ofelia runs the pull every two minutes", () => {
    expect(read("docker", "docker-compose.yml")).toContain('ofelia.job-exec.sync-bring.schedule: "@every 2m"');
    expect(read("image", "Dockerfile")).toContain("exec /app/cron-call.sh sync-bring' >> /usr/local/bin/sync-bring");
  });

  test("both shopping pages reach Bring! through the sync, and only through it", () => {
    // The pages used to call Bring! themselves on every add, tick and
    // delete, beside the sync: no amount or note after the first add, every
    // failure into the console, and an undo that fought them. Now a change
    // asks for a sync, which works out from the rows what Bring! lacks.
    for (const file of [["app", "shopping", "page.tsx"], ["app", "einkaufen", "page.tsx"]]) {
      const page = read("src", ...file);
      expect(page, file.join("/")).not.toMatch(/useBringAddItem|useBringRemoveItem|\/api\/bring\/items/);
      expect(page, file.join("/")).toContain("useBringLink(");
      expect(page, file.join("/")).toContain("changed: bring.changed");
    }
    // An undo re-inserts the rows unlinked; without it the next sync ticks
    // them off as "bought in Bring!". The pure function is tested above, this
    // pins that the undo actually uses it.
    const actions = read("src", "components", "shopping", "use-shopping-actions.ts");
    const restore = actions.slice(actions.indexOf("const restore = async"));
    expect(restore).toMatch(/\.insert\(back\.map\(\(i\) => restoredRowForUndo\(i\)\)/);
    // Offline changes reach Bring! once the queue has drained — told by
    // whichever hook instance drained, not by the page's own (which loses
    // the race for the reconnect drain and never flips).
    const queue = read("src", "hooks", "use-offline-queue.ts");
    expect(queue).toMatch(/for \(const listener of drainListeners\) listener\(familyId, result\.syncedCount\);/);
    const link = read("src", "components", "shopping", "use-bring-link.ts");
    expect(link).toMatch(/useEffect\(\(\) => onQueueDrained\(\(\) => changed\(\)\), \[changed\]\);/);
  });

  test("deletions are recorded by a trigger, for every path that deletes", () => {
    const sql = read("docker", "migrations/005_bring_pull_sync.sql");
    expect(sql).toContain("AFTER DELETE ON public.shopping_items");
    expect(sql).toContain("WHEN (OLD.bring_item_id IS NOT NULL AND OLD.checked IS NOT TRUE)");
  });
});
