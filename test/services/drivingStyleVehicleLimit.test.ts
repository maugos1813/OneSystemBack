import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * A vehicle with its own speed limit is judged by it (a lorry is not held to a car's limit), in the app's driving style; the limit the
 * caller passes is then only for the vehicles without one. The public API leaves the vehicle limits off: its limit is the limit.
 */
const harness = vi.hoisted(() => ({ pg: null as unknown as { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> } }));

vi.mock("../../src/db/client.js", () => ({
  db: {
    execute: async (query: SQL) => {
      const { sql, params } = new PgDialect().sqlToQuery(query);
      return { rows: (await harness.pg.query(sql, params)).rows };
    },
  },
  pool: {},
}));

const DEV_LORRY = "00000000-0000-4000-8000-0000000000a1";
const DEV_VAN = "00000000-0000-4000-8000-0000000000b1";
const LORRY = { id: "00000000-0000-4000-8000-0000000000e1", name: "LORRY", plate: "LL111LL", fleetGroup: null, deviceId: DEV_LORRY, speedLimitKmh: 90 };
const VAN = { id: "00000000-0000-4000-8000-0000000000e2", name: "VAN", plate: "VV222VV", fleetGroup: null, deviceId: DEV_VAN, speedLimitKmh: null };

vi.mock("../../src/services/vehicle.service.js", () => ({ listVehiclesForOrg: async () => [LORRY, VAN] }));
vi.mock("../../src/services/vehicleAssignment.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/vehicleAssignment.service.js")>()),
  getAssignmentWindows: async () =>
    new Map([
      [LORRY.id, [{ deviceId: DEV_LORRY, from: new Date(0), to: null }]],
      [VAN.id, [{ deviceId: DEV_VAN, from: new Date(0), to: null }]],
    ]),
}));

const { getDrivingStyle, clearDrivingStyleCache } = await import("../../src/services/drivingStyle.service.js");

const day = (hhmmss: string) => new Date(`2026-10-09T${hhmmss}Z`);
const M_PER_DEG = 111_320;

/** One report every 4 s driving north at a steady `speed`. */
async function drive(device: string, from: string, to: string, speed: number, lat0: number) {
  let lat = lat0;
  for (let t = day(from).getTime(); t <= day(to).getTime(); t += 4000) {
    await harness.pg.query("insert into positions (device_id, ts, lat, lng, speed, angle) values ($1, $2, $3, $4, $5, $6)", [device, new Date(t).toISOString(), lat, 9, speed, 0]);
    lat += ((speed / 3.6) * 4) / M_PER_DEG;
  }
}

beforeAll(async () => {
  harness.pg = new PGlite() as unknown as typeof harness.pg;
  await harness.pg.query(
    "create table positions (device_id uuid not null, ts timestamptz not null, lat double precision not null, lng double precision not null, speed integer not null, angle integer not null)",
    [],
  );
  // Both drive for ten minutes at a steady 105 km/h: over a lorry's 90, under the usual 120.
  await drive(DEV_LORRY, "08:00:00", "08:10:00", 105, 45.0);
  await drive(DEV_VAN, "08:00:00", "08:10:00", 105, 45.5);
});

afterAll(async () => {
  await (harness.pg as unknown as PGlite).close();
});

const query = { days: 1, from: day("07:00:00"), to: day("09:00:00"), speedLimitKmh: 120 };
const speeding = (result: Awaited<ReturnType<typeof getDrivingStyle>>, name: string) => result.vehicles.find((v) => v.name === name)!.incidents.speeding;

describe("a vehicle's own speed limit", () => {
  it("judges the vehicle by its own limit and the rest by the one passed", async () => {
    const result = await getDrivingStyle({ ...query, orgId: "org-own", useVehicleLimits: true });
    expect(speeding(result, "LORRY")).toBe(1);
    expect(speeding(result, "VAN")).toBe(0);
  });

  it("ignores the vehicle limits when asked not to (the public API)", async () => {
    const result = await getDrivingStyle({ ...query, orgId: "org-one" });
    expect(speeding(result, "LORRY")).toBe(0);
    expect(speeding(result, "VAN")).toBe(0);
  });

  it("uses the limit passed for the vehicles that have none", async () => {
    const result = await getDrivingStyle({ ...query, orgId: "org-low", speedLimitKmh: 100, useVehicleLimits: true });
    expect(speeding(result, "LORRY")).toBe(1);
    expect(speeding(result, "VAN")).toBe(1);
  });

  it("forgets the finished numbers when a limit changes", async () => {
    const closed = { ...query, orgId: "org-cache", useVehicleLimits: true };
    expect(speeding(await getDrivingStyle(closed), "LORRY")).toBe(1);
    LORRY.speedLimitKmh = 130;
    expect(speeding(await getDrivingStyle(closed), "LORRY")).toBe(1); // still the cached numbers
    clearDrivingStyleCache();
    expect(speeding(await getDrivingStyle(closed), "LORRY")).toBe(0);
    LORRY.speedLimitKmh = 90;
  });
});
