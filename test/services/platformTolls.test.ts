import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Peajes for a client and its whole team in one switch (the platform's Clienti view). */
vi.mock("../../src/db/client.js", async () => {
  const schema = await import("../../src/db/schema/index.js");
  const pg = new PGlite();
  return { db: drizzle(pg, { schema }), pool: {}, __pg: pg };
});

const clientModule = (await import("../../src/db/client.js")) as unknown as { __pg: PGlite };
const { listOrganizations, setOrganizationTolls } = await import("../../src/services/platform.service.js");
const pg = clientModule.__pg;

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const arr = (keys: string[] | null) => (keys === null ? "NULL" : `ARRAY[${keys.map((k) => `'${k}'`).join(",")}]::text[]`);

async function seed(orgModules: string[] | null, team: Array<[string, string[] | null]>) {
  await pg.exec("DELETE FROM users; DELETE FROM organizations;");
  await pg.exec(`INSERT INTO organizations (id, name, plan, modules) VALUES ('${ORG}', 'Gamonal', 'free', ${arr(orgModules)}), ('${OTHER}', 'Otro', 'free', NULL)`);
  for (const [role, modules] of team) await pg.exec(`INSERT INTO users (org_id, role, modules) VALUES ('${ORG}', '${role}', ${arr(modules)})`);
  await pg.exec(`INSERT INTO users (org_id, role, modules) VALUES ('${OTHER}', 'viewer', ARRAY['mapa']::text[])`);
}
const stored = async (role: string) =>
  (await pg.query<{ modules: string[] | null }>(`SELECT modules FROM users WHERE org_id='${ORG}' AND role='${role}' LIMIT 1`)).rows[0]!.modules;
const orgModules = async () => (await pg.query<{ modules: string[] | null }>(`SELECT modules FROM organizations WHERE id='${ORG}'`)).rows[0]!.modules;
const flag = async (id = ORG) => (await listOrganizations()).find((o) => o.id === id)!.tolls;

beforeAll(async () => {
  await pg.exec(`
    CREATE TABLE organizations (id uuid PRIMARY KEY, name text NOT NULL, plan text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), modules text[]);
    CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL, role text NOT NULL, modules text[]);
    CREATE TABLE vehicles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL);
    CREATE TABLE devices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL, last_seen_at timestamptz);
  `);
});
afterAll(async () => {
  await pg.close();
});
beforeEach(() => seed(null, [["owner", null], ["manager", ["mapa", "historial"]], ["viewer", null]]));

describe("Peajes for a client and its team", () => {
  it("starts off: the team has not got it", async () => {
    expect(await flag()).toBe(false);
  });

  it("on gives it to everyone, including a user with the default package", async () => {
    expect(await setOrganizationTolls(ORG, true)).toEqual({ tolls: true });
    expect(await stored("manager")).toEqual(["mapa", "historial", "peajes"]);
    expect(await stored("viewer")).toEqual(["mapa", "historial", "alertas", "vehiculos", "geocercas", "peajes"]);
    expect(await orgModules()).toBeNull();
    expect(await flag()).toBe(true);
  });

  it("on also lifts it in a limited client, without touching its other sections", async () => {
    await seed(["mapa", "historial"], [["owner", null], ["manager", ["mapa"]]]);
    expect(await flag()).toBe(false);
    await setOrganizationTolls(ORG, true);
    expect(await orgModules()).toEqual(["mapa", "historial", "peajes"]);
    expect(await stored("manager")).toEqual(["mapa", "peajes"]);
    expect(await flag()).toBe(true);
  });

  it("off takes it from the team and from a client that had no limit", async () => {
    await setOrganizationTolls(ORG, true);
    await setOrganizationTolls(ORG, false);
    expect(await stored("manager")).toEqual(["mapa", "historial"]);
    expect(await orgModules()).toContain("mapa");
    expect(await orgModules()).not.toContain("peajes");
    expect(await flag()).toBe(false);
  });

  it("is a client's own: another client is left alone", async () => {
    await setOrganizationTolls(ORG, true);
    expect(await flag(OTHER)).toBe(false);
    expect((await pg.query<{ modules: string[] }>(`SELECT modules FROM users WHERE org_id='${OTHER}'`)).rows[0]!.modules).toEqual(["mapa"]);
  });

  it("answers undefined for an unknown client", async () => {
    expect(await setOrganizationTolls("00000000-0000-4000-8000-0000000000ff", true)).toBeUndefined();
  });
});
