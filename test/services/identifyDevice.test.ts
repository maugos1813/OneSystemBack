import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Which trackers the port lets in: known ones always, new ones only with a real IMEI and within the hourly budget. */

vi.mock("../../src/db/client.js", async () => {
  const schema = await import("../../src/db/schema/index.js");
  const pg = new PGlite();
  return { db: drizzle(pg, { schema }), pool: {}, __pg: pg };
});

const clientModule = (await import("../../src/db/client.js")) as unknown as { __pg: PGlite };
const { identifyConnectingDevice, resetNewDeviceBudget, isValidImei } = await import("../../src/services/device.service.js");
const pg = clientModule.__pg;

// Real IMEIs (Luhn check digit right) and one with the last digit changed.
const VALID = ["356307042441013", "353742379862535", "860848088100319"];
const INVALID = "356307042441014";
const KNOWN_ODD = "123456789012345"; // already in the table although its check digit is wrong

beforeAll(async () => {
  await pg.exec(`
    CREATE TYPE device_status AS ENUM ('unclaimed', 'active', 'disabled');
    CREATE TYPE device_source AS ENUM ('teltonika', 'radius_velocity');
    CREATE TABLE devices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid, imei varchar(20) NOT NULL UNIQUE,
      model varchar(50) NOT NULL DEFAULT 'FMB204', serial_number varchar(32), firmware varchar(32),
      status device_status NOT NULL DEFAULT 'unclaimed', source device_source NOT NULL DEFAULT 'teltonika',
      last_seen_at timestamptz, green_driving_since timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
});

beforeEach(async () => {
  await pg.exec(`DELETE FROM devices; INSERT INTO devices (imei, org_id, status) VALUES ('${KNOWN_ODD}', gen_random_uuid(), 'active');`);
  resetNewDeviceBudget(2);
});

const count = async () => Number((await pg.query<{ n: string }>("SELECT count(*) n FROM devices")).rows[0]!.n);

describe("a tracker connecting to the port", () => {
  it("fixtures are what they claim", () => {
    for (const imei of VALID) expect(isValidImei(imei)).toBe(true);
    expect(isValidImei(INVALID)).toBe(false);
    expect(isValidImei(KNOWN_ODD)).toBe(false);
  });

  it("lets a known tracker in, even with an IMEI that would not pass as new", async () => {
    const outcome = await identifyConnectingDevice(KNOWN_ODD);
    expect("device" in outcome && outcome.device.imei).toBe(KNOWN_ODD);
    expect(await count()).toBe(1);
  });

  it("registers a real new IMEI as unclaimed", async () => {
    const outcome = await identifyConnectingDevice(VALID[0]!);
    expect("device" in outcome && outcome.device.status).toBe("unclaimed");
    expect(await count()).toBe(2);
  });

  it("refuses a made-up IMEI without writing anything", async () => {
    expect(await identifyConnectingDevice(INVALID)).toEqual({ refused: "invalid_imei" });
    expect(await identifyConnectingDevice("abc")).toEqual({ refused: "invalid_imei" });
    expect(await count()).toBe(1);
  });

  it("stops registering new trackers once the hour's budget is spent, but known ones keep getting in", async () => {
    expect("device" in (await identifyConnectingDevice(VALID[0]!))).toBe(true);
    expect("device" in (await identifyConnectingDevice(VALID[1]!))).toBe(true);
    expect(await identifyConnectingDevice(VALID[2]!)).toEqual({ refused: "too_many_new_devices" });
    // The ones registered and the one already known are unaffected.
    expect("device" in (await identifyConnectingDevice(VALID[0]!))).toBe(true);
    expect("device" in (await identifyConnectingDevice(KNOWN_ODD))).toBe(true);
    expect(await count()).toBe(3);
  });

  it("a known tracker reconnecting does not spend the budget", async () => {
    for (let i = 0; i < 5; i++) await identifyConnectingDevice(KNOWN_ODD);
    expect("device" in (await identifyConnectingDevice(VALID[0]!))).toBe(true);
    expect("device" in (await identifyConnectingDevice(VALID[1]!))).toBe(true);
  });
});
