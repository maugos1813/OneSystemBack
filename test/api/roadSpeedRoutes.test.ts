import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getUserModules: vi.fn() }));

vi.mock("../../src/services/userModules.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/userModules.service.js")>()),
  getUserModules: mocks.getUserModules,
}));

const { buildApp } = await import("../../src/api/app.js");

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  mocks.getUserModules.mockReset();
  mocks.getUserModules.mockResolvedValue(["historial"]);
});

const login = () => ({ authorization: `Bearer ${app.jwt.sign({ userId: "u-road", orgId: "org-road", role: "viewer", allowedArea: null } as never)}` });
const post = (payload: unknown, headers: Record<string, string> = login()) =>
  app.inject({ method: "POST", url: "/road-speed-limits", headers, payload: payload as object });

describe("POST /road-speed-limits", () => {
  it("needs a login", async () => {
    expect((await post({ points: [[45.1, 9.0]] }, {})).statusCode).toBe(401);
  });

  it("is for clients with the Storico", async () => {
    mocks.getUserModules.mockResolvedValue(["alertas"]);
    expect((await post({ points: [[45.1, 9.0]] })).statusCode).toBe(403);
  });

  it("answers a limit per point, null off the roads, with or without a heading", async () => {
    // A22 at Bolzano (110 for cars) with and without a heading, then a point in the sea.
    const res = await post({ points: [[46.491375, 11.3591755], [46.491375, 11.3591755, 90], [40.0, 12.0, null]] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ limits: [110, 110, null] });
  });

  it("refuses points that are not coordinates, and too many of them", async () => {
    expect((await post({ points: [[200, 9.0]] })).statusCode).toBe(400);
    expect((await post({ points: [["a", "b"]] })).statusCode).toBe(400);
    expect((await post({ points: Array.from({ length: 6001 }, () => [45, 9]) })).statusCode).toBe(400);
    expect((await post({})).statusCode).toBe(400);
  });
});
