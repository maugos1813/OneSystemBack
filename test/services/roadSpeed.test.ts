import { describe, expect, it } from "vitest";
import { getRoadSpeedIndex, parseRoadSpeed, roadLimitAt, roadLimitsForPoints, ROAD_CLASSES } from "../../src/services/roadSpeed.service.js";

/** Makes the contents of a road speed file (the format is described in the service) from a few ways. */
function encode(ways: Array<{ cls: (typeof ROAD_CLASSES)[number]; fwd: number; bwd?: number; hgv?: number; points: Array<[number, number]> }>): Buffer {
  const out: number[] = [];
  const varint = (n: number) => {
    for (;;) {
      const b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) out.push(b | 0x80);
      else {
        out.push(b);
        return;
      }
    }
  };
  const zig = (n: number) => (n >= 0 ? n * 2 : -n * 2 - 1);
  for (const way of ways) {
    out.push(ROAD_CLASSES.indexOf(way.cls) + 1, way.fwd, way.bwd ?? way.fwd, way.hgv ?? 0);
    varint(way.points.length);
    let la = 0;
    let lo = 0;
    for (const [lat, lng] of way.points) {
      const ilat = Math.round(lat * 1e6);
      const ilng = Math.round(lng * 1e6);
      varint(zig(ilat - la));
      varint(zig(ilng - lo));
      la = ilat;
      lo = ilng;
    }
  }
  const header = Buffer.alloc(8);
  header.write("RSL1", 0, "latin1");
  header.writeUInt32LE(ways.length, 4);
  return Buffer.concat([header, Buffer.from(out)]);
}

// A motorway running east along latitude 45.0 and a residential street crossing it going north along longitude 9.001.
const MOTORWAY: Array<[number, number]> = [[45.0, 9.0], [45.0, 9.002], [45.0, 9.004]];
const STREET: Array<[number, number]> = [[44.999, 9.001], [45.001, 9.001]];
const index = parseRoadSpeed(
  encode([
    { cls: "motorway", fwd: 130, bwd: 110, hgv: 80, points: MOTORWAY },
    { cls: "residential", fwd: 30, points: STREET },
    { cls: "primary", fwd: 90, points: [[45.1, 9.0], [45.1, 9.01]] },
  ]),
);

describe("the speed limit of the road under a position", () => {
  it("is the limit of the road the position is on", () => {
    expect(roadLimitAt(index, 45.1, 9.005)).toMatchObject({ kmh: 90, roadClass: "primary", hgvKmh: null });
  });

  it("is nothing where no road with a noted limit is within reach", () => {
    expect(roadLimitAt(index, 45.1005, 9.005)).toBeNull(); // about 55 m off the road
    expect(roadLimitAt(index, 40.0, 12.0)).toBeNull();
  });

  it("takes the limit of the direction the vehicle goes where each way has its own", () => {
    expect(roadLimitAt(index, 45.0, 9.003, 90)?.kmh).toBe(130); // east: along the road's drawn direction
    expect(roadLimitAt(index, 45.0, 9.003, 270)?.kmh).toBe(110); // west: against it
  });

  it("tells a lorry's own limit when the road has one", () => {
    expect(roadLimitAt(index, 45.0, 9.003, 90)?.hgvKmh).toBe(80);
  });

  it("picks, where two roads cross, the one that runs the way the vehicle goes", () => {
    // 5 m from the street and 3 m from the motorway's line at the crossing: the heading decides.
    const lat = 45.00003;
    const lng = 9.00104;
    expect(roadLimitAt(index, lat, lng, 90)?.roadClass).toBe("motorway");
    expect(roadLimitAt(index, lat, lng, 0)?.roadClass).toBe("residential");
  });

  it("answers a whole route at once, null for the points off any road", () => {
    expect(roadLimitsForPoints([[45.0, 9.0], [0, 0]])).toEqual([expect.any(Number), null]);
  });

  it("refuses a file that is not one of ours", () => {
    expect(() => parseRoadSpeed(Buffer.from("nope nope nope"))).toThrow();
  });
});

describe("the shipped file (data/roadspeed-it.bin.gz)", () => {
  it("holds the roads of Italy with a noted limit", () => {
    const real = getRoadSpeedIndex();
    expect(real.count).toBeGreaterThan(500_000);
    // The Brennero motorway: 110 km/h for cars, 60 for lorries, where it starts in Bolzano.
    expect(roadLimitAt(real, 46.491375, 11.3591755)).toMatchObject({ kmh: 110, roadClass: "motorway", hgvKmh: 60 });
  });
});
