import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

/**
 * The speed limit of the road a position is on, from OpenStreetMap's `maxspeed` (every road of Italy that has one noted: about
 * 540,000 stretches). The file is made offline by scripts/packRoadSpeed.py from Geofabrik's Italy extract and is never fetched at
 * runtime. Data © OpenStreetMap contributors, ODbL (https://www.openstreetmap.org/copyright).
 *
 * File format (gzip of): "RSL1", uint32 count, then per way: class, forward, backward, hgv (one byte each: the class is the index in
 * ROAD_CLASSES + 1 and the limits are km/h, 0 = none), a varint with the number of points, then the points as zigzag-varint deltas of
 * latitude and longitude in millionths of a degree from the previous point (the first from 0,0).
 *
 * Where a road has no limit noted nothing is returned: a vehicle there is not judged, rather than by an invented limit.
 */

export const ROAD_CLASSES = [
  "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link",
  "tertiary", "tertiary_link", "unclassified", "residential", "living_street",
] as const;

/** A report this close (m) to a road is on it; GPS is good to a few metres, and a road's drawn line is not exactly its centre. */
const MAX_DISTANCE_M = 35;
/** When the vehicle's heading is known, a road running across it counts as this much (m) further away: it is a crossing, not the road it drives. */
const MISALIGNED_PENALTY_M = 15;
const CELL = 10_000; // 0.01° ≈ 1.1 km
const M_PER_UNIT = 0.11132; // metres per millionth of a degree of latitude

export interface RoadSpeedIndex {
  count: number;
  forward: Uint8Array;
  backward: Uint8Array;
  hgv: Uint8Array;
  roadClass: Uint8Array;
  /** Where each way's points start (and `count` + 1 entries, the last being the total). */
  start: Uint32Array;
  lat: Int32Array;
  lng: Int32Array;
  cells: Map<number, number[]>;
  /** Scratch: the last lookup that looked at each way, so a way met in several cells is measured once. */
  seen: Uint32Array;
  lookups: number;
}

const cellKey = (lat: number, lng: number) => Math.floor(lat / CELL) * 4096 + Math.floor(lng / CELL);

/** Builds the index from the (already gunzipped) file contents. */
export function parseRoadSpeed(data: Buffer): RoadSpeedIndex {
  if (data.toString("latin1", 0, 4) !== "RSL1") throw new Error("Not a road speed file");
  const count = data.readUInt32LE(4);
  const forward = new Uint8Array(count);
  const backward = new Uint8Array(count);
  const hgv = new Uint8Array(count);
  const roadClass = new Uint8Array(count);
  const start = new Uint32Array(count + 1);
  // A first pass over the headers is not possible with varints, so the points are collected as they come.
  let lat = new Int32Array(1 << 22);
  let lng = new Int32Array(1 << 22);
  let total = 0;
  let pos = 8;
  const varint = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = data[pos++]!;
      result += (b & 0x7f) * 2 ** shift;
      if (b < 0x80) return result;
      shift += 7;
    }
  };
  const unzig = (n: number) => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);
  for (let w = 0; w < count; w++) {
    roadClass[w] = data[pos++]!;
    forward[w] = data[pos++]!;
    backward[w] = data[pos++]!;
    hgv[w] = data[pos++]!;
    const n = varint();
    start[w] = total;
    if (total + n > lat.length) {
      const grown = Math.max(lat.length * 2, total + n);
      const nl = new Int32Array(grown);
      const ng = new Int32Array(grown);
      nl.set(lat);
      ng.set(lng);
      lat = nl;
      lng = ng;
    }
    let la = 0;
    let lo = 0;
    for (let i = 0; i < n; i++) {
      la += unzig(varint());
      lo += unzig(varint());
      lat[total] = la;
      lng[total] = lo;
      total++;
    }
  }
  start[count] = total;

  // Every cell a way's line crosses (stepping along each stretch so a long straight one leaves none out) lists it.
  const cells = new Map<number, number[]>();
  const STEP = CELL / 2;
  for (let w = 0; w < count; w++) {
    const keys = new Set<number>();
    for (let i = start[w]!; i < start[w + 1]! - 1; i++) {
      const a0 = lat[i]!, b0 = lng[i]!, a1 = lat[i + 1]!, b1 = lng[i + 1]!;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(a1 - a0), Math.abs(b1 - b0)) / STEP));
      for (let s = 0; s <= steps; s++) keys.add(cellKey(a0 + ((a1 - a0) * s) / steps, b0 + ((b1 - b0) * s) / steps));
    }
    for (const key of keys) {
      const list = cells.get(key);
      if (list) list.push(w);
      else cells.set(key, [w]);
    }
  }
  return { count, forward, backward, hgv, roadClass, start, lat: lat.subarray(0, total), lng: lng.subarray(0, total), cells, seen: new Uint32Array(count), lookups: 0 };
}

export interface RoadLimit {
  /** km/h for a car. */
  kmh: number;
  /** The road's class (see ROAD_CLASSES). */
  roadClass: (typeof ROAD_CLASSES)[number];
  /** A limit for lorries noted on this road, when there is one. */
  hgvKmh: number | null;
}

const toRad = Math.PI / 180;

/**
 * The limit of the road at a point, or null when there is no road with a noted limit within MAX_DISTANCE_M. `headingDeg` (the way the
 * vehicle goes, 0 = north) picks the road that runs the same way where two cross, and the limit of its own direction on the few roads
 * that have a different one each way.
 */
export function roadLimitAt(index: RoadSpeedIndex, latDeg: number, lngDeg: number, headingDeg: number | null = null): RoadLimit | null {
  const lat0 = Math.round(latDeg * 1e6);
  const lng0 = Math.round(lngDeg * 1e6);
  const mPerLng = M_PER_UNIT * Math.cos(latDeg * toRad);
  const marginLat = MAX_DISTANCE_M / M_PER_UNIT;
  const marginLng = MAX_DISTANCE_M / mPerLng;
  const stamp = ++index.lookups;
  let best = Infinity;
  let bestWay = -1;
  let bestForward = true;
  const cy = Math.floor(lat0 / CELL);
  const cx = Math.floor(lng0 / CELL);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const list = index.cells.get((cy + dy) * 4096 + cx + dx);
      if (!list) continue;
      for (const w of list) {
        if (index.seen[w] === stamp) continue;
        index.seen[w] = stamp;
        for (let i = index.start[w]!; i < index.start[w + 1]! - 1; i++) {
          const a0 = index.lat[i]!, b0 = index.lng[i]!, a1 = index.lat[i + 1]!, b1 = index.lng[i + 1]!;
          if (lat0 < Math.min(a0, a1) - marginLat || lat0 > Math.max(a0, a1) + marginLat) continue;
          if (lng0 < Math.min(b0, b1) - marginLng || lng0 > Math.max(b0, b1) + marginLng) continue;
          const ax = (b0 - lng0) * mPerLng, ay = (a0 - lat0) * M_PER_UNIT;
          const bx = (b1 - lng0) * mPerLng, by = (a1 - lat0) * M_PER_UNIT;
          const sx = bx - ax, sy = by - ay;
          const len2 = sx * sx + sy * sy;
          const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * sx + ay * sy) / len2));
          const distance = Math.hypot(ax + t * sx, ay + t * sy);
          if (distance > MAX_DISTANCE_M) continue;
          let score = distance;
          let forward = true;
          if (headingDeg !== null && len2 > 0) {
            // The stretch's own direction (east of north, like a heading) against the vehicle's.
            const bearing = (Math.atan2(sx, sy) / toRad + 360) % 360;
            const diff = Math.abs(((headingDeg - bearing + 540) % 360) - 180);
            forward = diff <= 90;
            if (diff > 45 && diff < 135) score += MISALIGNED_PENALTY_M;
          }
          if (score < best) {
            best = score;
            bestWay = w;
            bestForward = forward;
          }
        }
      }
    }
  }
  if (bestWay < 0) return null;
  const kmh = (bestForward ? index.forward[bestWay] : index.backward[bestWay]) || index.forward[bestWay] || index.backward[bestWay]!;
  if (!kmh) return null;
  const cls = ROAD_CLASSES[index.roadClass[bestWay]! - 1];
  return { kmh, roadClass: cls ?? "unclassified", hgvKmh: index.hgv[bestWay] || null };
}

let loaded: RoadSpeedIndex | null = null;

/** The shipped file, read the first time it is needed (about a second: the server does not wait for it to start). */
export function getRoadSpeedIndex(): RoadSpeedIndex {
  if (!loaded) loaded = parseRoadSpeed(gunzipSync(readFileSync(new URL("../../data/roadspeed-it.bin.gz", import.meta.url))));
  return loaded;
}

/**
 * The limit of the road under each point `[lat, lng, heading?]` (null where no road with a noted limit is there). The heading only
 * counts for a vehicle that is moving: pass null for it otherwise.
 */
export function roadLimitsForPoints(points: ReadonlyArray<readonly [number, number, (number | null | undefined)?]>): Array<number | null> {
  const index = getRoadSpeedIndex();
  return points.map(([lat, lng, heading]) => roadLimitAt(index, lat, lng, heading ?? null)?.kmh ?? null);
}

/**
 * The same as `roadLimitsForPoints` for a long route (thousands of points, as the background job reads them): it hands the event loop
 * back every `chunk` points, so the devices reporting in are not kept waiting while it works.
 */
export async function roadLimitsForPointsAsync(
  points: ReadonlyArray<readonly [number, number, (number | null | undefined)?]>,
  chunk = 1000,
): Promise<Array<number | null>> {
  const index = getRoadSpeedIndex();
  const out: Array<number | null> = new Array(points.length);
  for (let start = 0; start < points.length; start += chunk) {
    const end = Math.min(start + chunk, points.length);
    for (let i = start; i < end; i++) {
      const [lat, lng, heading] = points[i]!;
      out[i] = roadLimitAt(index, lat, lng, heading ?? null)?.kmh ?? null;
    }
    if (end < points.length) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return out;
}
