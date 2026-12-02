import { describe, expect, it } from "vitest";
import { analyzeRoute, summarizeRoad, type RoadPoint } from "../../src/services/roadDriving.service.js";

/** Pure: how a route is judged against the limit of each road, the hour it is kept in, and what is read off the totals. */
const T0 = Date.UTC(2026, 11, 1, 10, 59, 0);
/** A report every 5 s, `n` of them, all at the same speed (the position hardly matters: the limits are given). */
const steady = (n: number, speed: number, startS = 0): RoadPoint[] =>
  Array.from({ length: n }, (_, k) => ({ ts: new Date(T0 + (startS + 5 * k) * 1000), lat: 45 + k * 0.0002, lng: 9, speed }));
const same = (n: number, limit: number | null) => Array.from({ length: n }, () => limit);

describe("analyzeRoute", () => {
  it("counts the time and distance over the limit of the road, and one stretch when it lasts", () => {
    const { hours, stretches } = analyzeRoute(steady(13, 130), same(13, 110));
    expect(stretches).toHaveLength(1);
    expect(stretches[0]).toMatchObject({ peakSpeed: 130, limitKmh: 110, durationS: 55 });
    const total = [...hours.values()].reduce((s, h) => ({ moving: s.moving + h.movingS, known: s.known + h.knownS, over: s.over + h.overS }), { moving: 0, known: 0, over: 0 });
    expect(total).toEqual({ moving: 60, known: 60, over: 60 });
  });

  it("does not count a stretch shorter than ten seconds (a GPS blip), though its time is over", () => {
    const { stretches, hours } = analyzeRoute(steady(3, 130), same(3, 110));
    expect(stretches).toHaveLength(0);
    expect([...hours.values()][0]!.overS).toBe(10);
  });

  it("does not judge a road with no limit in the map, and says how much of the driving had one", () => {
    const points = steady(13, 130);
    const limits = [...same(6, 110), ...same(7, null)];
    const { hours, stretches } = analyzeRoute(points, limits);
    const h = [...hours.values()].reduce((s, x) => ({ moving: s.moving + x.movingS, known: s.known + x.knownS }), { moving: 0, known: 0 });
    expect(h.moving).toBe(60);
    expect(h.known).toBe(25);
    expect(stretches).toHaveLength(1); // the 25 s on the road with a limit; the rest is not judged
  });

  it("splits the stretches where the speed drops under the limit", () => {
    const speeds = [130, 130, 130, 130, 90, 90, 130, 130, 130, 130];
    const points = steady(10, 0).map((p, i) => ({ ...p, speed: speeds[i]! }));
    expect(analyzeRoute(points, same(10, 110)).stretches).toHaveLength(2);
  });

  it("does not count a parked vehicle, a long silence or a GPS jump", () => {
    const parked = analyzeRoute(steady(20, 0), same(20, 50));
    expect([...parked.hours.values()].reduce((s, h) => s + h.movingS, 0)).toBe(0);
    const silent: RoadPoint[] = [
      { ts: new Date(T0), lat: 45, lng: 9, speed: 130 },
      { ts: new Date(T0 + 600_000), lat: 45.1, lng: 9, speed: 130 },
    ];
    expect(analyzeRoute(silent, [110, 110]).hours.size).toBe(0);
    const jump: RoadPoint[] = [
      { ts: new Date(T0), lat: 45, lng: 9, speed: 100 },
      { ts: new Date(T0 + 5000), lat: 46, lng: 9, speed: 100 },
    ];
    expect(analyzeRoute(jump, [110, 110]).hours.size).toBe(0);
  });

  it("keeps each step in the hour of its later report, and the tolls in the hour they were passed", () => {
    // Reports from 10:59:00: the step that ends at or after 11:00:00 belongs to the 11:00 hour; a toll at 10:59:30 and one at 12:29.
    const { hours } = analyzeRoute(steady(30, 100), same(30, 110), [new Date(T0 + 30_000), new Date(T0 + 90 * 60_000)]);
    const byHour = [...hours.values()].sort((a, b) => a.hour.getTime() - b.hour.getTime());
    expect(byHour.map((h) => h.hour.toISOString())).toEqual(["2026-12-01T10:00:00.000Z", "2026-12-01T11:00:00.000Z", "2026-12-01T12:00:00.000Z"]);
    expect(byHour[0]!.movingS).toBe(55);
    expect(byHour[1]!.movingS).toBe(90);
    expect(byHour.map((h) => h.tollStations)).toEqual([1, 0, 1]);
  });
});

describe("hard drops of speed between reports (the estimate for a tracker that reports every 30 s)", () => {
  /** Reports `gapS` seconds apart with the given speeds. */
  const at = (gapS: number, speeds: number[]): RoadPoint[] => speeds.map((speed, k) => ({ ts: new Date(T0 + k * gapS * 1000), lat: 45 + k * 0.001, lng: 9, speed }));
  const drops = (points: RoadPoint[], tolls: Date[] = []) => [...analyzeRoute(points, points.map(() => null), tolls).hours.values()].reduce((n, h) => n + h.hardDrops, 0);

  it("counts a drop of 50 km/h or more between two reports 20-40 s apart", () => {
    expect(drops(at(30, [100, 40]))).toBe(1);
    expect(drops(at(30, [100, 40, 100, 45]))).toBe(2);
  });

  it("does not count a smaller drop, a drop between close reports (a tracker that sees them is measured the usual way), or one that ends at a stop", () => {
    expect(drops(at(30, [100, 55]))).toBe(0);
    expect(drops(at(5, [100, 40]))).toBe(0);
    expect(drops(at(30, [100, 3]))).toBe(0);
  });

  it("does not count a slowing at a toll station", () => {
    expect(drops(at(30, [120, 50]), [new Date(T0 + 40_000)])).toBe(0);
    expect(drops(at(30, [120, 50]), [new Date(T0 + 20 * 60_000)])).toBe(1);
  });
});

describe("summarizeRoad", () => {
  const totals = { movingS: 7200, knownS: 3600, overS: 360, km: 200, knownKm: 100, overKm: 12, tollStations: 8, hardDrops: 3, stretches: 5, maxOverKmh: 17 };

  it("gives the percentages of the time and distance over the limit and how much of the driving had one", () => {
    expect(summarizeRoad(totals, false)).toEqual({
      movingHours: 2,
      knownPct: 50,
      timeOverPct: 10,
      distanceOverPct: 12,
      overStretches: 5,
      maxOverKmh: 17,
      tolls: null,
      slowdowns: { count: 3, per100Km: 1.5 },
    });
  });

  it("counts a toll for every two stations, per 100 km, only for who has Peajes", () => {
    expect(summarizeRoad(totals, true)!.tolls).toEqual({ stations: 8, tolls: 4, per100Km: 2 });
    expect(summarizeRoad({ ...totals, km: 10 }, true)!.tolls!.per100Km).toBeNull();
  });

  it("gives no count of slowdowns while some hour of the window is still to be read again", () => {
    expect(summarizeRoad({ ...totals, hardDrops: null }, false)!.slowdowns).toBeNull();
    expect(summarizeRoad({ ...totals, km: 10 }, false)!.slowdowns).toEqual({ count: 3, per100Km: null });
  });

  it("says nothing for a vehicle that did not drive, and no percentage without a known limit", () => {
    expect(summarizeRoad(undefined, false)).toBeNull();
    expect(summarizeRoad({ ...totals, movingS: 0 }, false)).toBeNull();
    const none = summarizeRoad({ ...totals, knownS: 0, knownKm: 0, overS: 0, overKm: 0 }, false)!;
    expect([none.knownPct, none.timeOverPct, none.distanceOverPct]).toEqual([0, null, null]);
  });
});
