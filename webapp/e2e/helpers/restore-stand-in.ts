import { test } from "@playwright/test";
import { freshModules } from "./fresh-modules";
import { FAMILY, type Row, type TableDb } from "./table-db";

/**
 * The connection a restore writes on (lib/backup/restore-db.ts), going into a
 * TableDb: `importBackup()` gives the real route with that driver under it.
 * What it writes is one INSERT per table with the rows as JSON, which is all
 * that is read here; a statement it does not know throws. The transaction, a
 * lost connection and the column types need the database
 * (restore-whole-live, restore-series-live).
 */
export function withRestoreInto(db: TableDb): { importBackup: () => typeof import("../../src/app/api/import/route").POST } {
  const driver = require.resolve("postgres");
  let undo = () => {};
  let allowed: string | undefined;

  function connection() {
    const run = (parts: TemplateStringsArray, ...values: unknown[]): Row[] => {
      const text = parts.join("?");
      if (text.includes("INSERT INTO public.families")) {
        const [id, name, join_code, setup_completed] = values;
        db.rows("families").push({ id, name, join_code, setup_completed });
        return [{ id }];
      }
      if (text.includes("schema_migrations")) return [{ name: "001_the_newest.sql" }];
      if (/^\s*(SELECT set_config|SET LOCAL ROLE|DELETE FROM public\.todo_events)/.test(text)) return [];
      throw new Error(`restore-stand-in does not know the statement ${text}`);
    };
    const sql = async (parts: TemplateStringsArray, ...values: unknown[]) => run(parts, ...values);
    const unsafe = async (text: string, [json]: [string]) => {
      const table = /^INSERT INTO public\."(\w+)"/.exec(text.trim())?.[1];
      if (!table) throw new Error(`restore-stand-in does not know the statement ${text}`);
      db.rows(table).push(...(JSON.parse(json) as Row[]));
    };
    return Object.assign(sql, { unsafe, begin: (work: (tx: unknown) => Promise<unknown>) => work(Object.assign(sql, { unsafe })), end: async () => {} });
  }

  test.beforeEach(() => {
    allowed = process.env.TIEDENWERK_ALLOW_NEW_FAMILIES;
    process.env.TIEDENWERK_ALLOW_NEW_FAMILIES = "true";
    require(driver);
    const cached = require.cache[driver]!;
    const real = cached.exports;
    const old = freshModules(/[\\/]src[\\/](lib[\\/]backup[\\/]|app[\\/]api[\\/](import|export)[\\/])/);
    cached.exports = connection;
    undo = () => {
      cached.exports = real;
      old();
    };
  });
  test.afterEach(() => {
    undo();
    if (allowed === undefined) delete process.env.TIEDENWERK_ALLOW_NEW_FAMILIES;
    else process.env.TIEDENWERK_ALLOW_NEW_FAMILIES = allowed;
  });
  return { importBackup: () => (require("../../src/app/api/import/route") as typeof import("../../src/app/api/import/route")).POST };
}

/** The rows of the family a restore made, by table. */
export const restoredRows = (db: TableDb, familyId: string) => (table: string) =>
  db.rows(table).filter((r) => r.family_id === familyId && familyId !== FAMILY);
