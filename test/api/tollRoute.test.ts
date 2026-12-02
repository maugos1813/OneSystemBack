import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The tolls of a route come from its own positions when asked for, not from passages stored while positions came in. */
const mocks = vi.hoisted(() => ({
  getUserModules: vi.fn(),
  isPlatformUser: vi.fn(),
  owningOrgOf: vi.fn(),
  getVehicleForOrg: vi.fn(),
  getVehicleDeviceWindows: vi.fn(),
  getPositionHistory: vi.fn(),
  plazas: [] as unknown[],
}));

vi.mock("../../src/services/userModules.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/userModules.service.js")>()),
  getUserModules: mocks.getUserModules,
}));
vi.mock("../../src/services/platform.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/platform.service.js")>()),
  isPlatformUser: mocks.isPlatformUser,
  owningOrgOf: mocks.owningOrgOf,
}));
vi.mock("../../src/services/vehicle.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/vehicle.service.js")>()),
  getVehicleForOrg: mocks.getVehicleForOrg,
}));
vi.mock("../../src/services/vehicleAssignment.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/vehicleAssignment.service.js")>()),
  getVehicleDeviceWindows: mocks.getVehicleDeviceWindows,
}));
vi.mock("../../src/services/position.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/position.service.js")>()),
  getPositionHistory: mocks.getPositionHistory,
}));
vi.mock("../../src/db/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/db/client.js")>()),
  db: { select: () => ({ from: async () => mocks.plazas }) },
}));

const { buildApp } = await import("../../src/api/app.js");
const { clearTollPlazaCache } = await import("../../src/services/tollDetection.service.js");

const VEHICLE = "00000000-0000-4000-8000-0000000000e1";
const PLAZA = { id: "p1", osmKey: "1", name: "Casello Test", operator: "Test SpA", lat: 45.5, lng: 9.2, points: [[45.5, 9.2]] };
const M = 111_320;
const point = (northM: number, seconds: number, speed: number) => ({ lat: 45.5 + northM / M, lng: 9.2, ts: new Date(Date.UTC(2026, 11, 2, 10, 0, seconds)), speed });

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  vi.resetAllMocks();
  clearTollPlazaCache();
  mocks.plazas = [PLAZA];
  mocks.getUserModules.mockResolvedValue(["peajes"]);
  mocks.getVehicleForOrg.mockResolvedValue({ id: VEHICLE, deviceId: "d1" });
  mocks.getVehicleDeviceWindows.mockResolvedValue([{ deviceId: "d1", from: new Date(0), to: null }]);
  // The history comes newest first, like the real one.
  mocks.getPositionHistory.mockResolvedValue([point(100, 8, 25), point(-100, 0, 25)]);
});

const login = (role = "viewer") => ({ authorization: `Bearer ${app.jwt.sign({ userId: "u-toll", orgId: "org-toll", role, allowedArea: null } as never)}` });
const get = (query: string, headers: Record<string, string> = login(), id = VEHICLE) => app.inject({ method: "GET", url: `/vehicles/${id}/tolls?${query}`, headers });
const q = "from=2026-12-02T00:00:00.000Z";

describe("GET /vehicles/:id/tolls", () => {
  it("needs a login and the Peajes section", async () => {
    expect((await get(q, {})).statusCode).toBe(401);
    mocks.getUserModules.mockResolvedValue(["historial"]);
    expect((await get(q)).statusCode).toBe(403);
  });

  it("finds the stations the positions went through, with no stored passage", async () => {
    const res = await get(q);
    expect(res.statusCode).toBe(200);
    const rows = res.json() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ plazaId: "p1", plazaName: "Casello Test", lat: 45.5, lng: 9.2, confirmed: true });
  });

  it("is empty for a route that stays on the motorway at speed", async () => {
    mocks.getPositionHistory.mockResolvedValue([point(100, 8, 110), point(-100, 0, 110)]);
    expect((await get(q)).json()).toEqual([]);
  });

  it("is empty, not an error, when there are no stations loaded or no device", async () => {
    mocks.plazas = [];
    clearTollPlazaCache();
    expect((await get(q)).json()).toEqual([]);
    mocks.getVehicleDeviceWindows.mockResolvedValue([]);
    expect((await get(q)).json()).toEqual([]);
  });

  it("answers 404 for a vehicle that is not the caller's, and 400 for a bad query", async () => {
    mocks.getVehicleForOrg.mockResolvedValue(undefined);
    expect((await get(q)).statusCode).toBe(404);
    expect((await get(q, login(), "nope")).statusCode).toBe(400);
    expect((await get("")).statusCode).toBe(400);
  });

  it("for OneSystec, is carried out on the client that owns the vehicle", async () => {
    mocks.isPlatformUser.mockResolvedValue(true);
    mocks.owningOrgOf.mockResolvedValue("org-client");
    expect((await get(q, login("admin"))).statusCode).toBe(200);
    expect(mocks.getVehicleForOrg).toHaveBeenCalledWith("org-client", VEHICLE, null);
  });
});
