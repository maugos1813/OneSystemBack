import { doublePrecision, integer, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { vehicles } from "./vehicles.js";

/**
 * How each vehicle drove against the speed limit of the road it was on, one row per vehicle and hour (UTC), worked out from its GPS
 * positions and the offline road-limit index (services/roadSpeed.service.ts). Positions are dropped after 6 months (Radius Velocity
 * routes after a week), this is the small record "Stile di guida" reads its percentages from. Written by services/roadDriving.service.ts.
 */
export const vehicleRoadHourly = pgTable(
  "vehicle_road_hourly",
  {
    vehicleId: uuid("vehicle_id")
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    /** Start of the hour. */
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    /** Seconds spent moving. */
    movingS: doublePrecision("moving_s").notNull(),
    /** Seconds spent moving on a road whose limit is known. */
    knownS: doublePrecision("known_s").notNull(),
    /** Seconds spent over the limit of the road. */
    overS: doublePrecision("over_s").notNull(),
    /** Kilometres driven (all of them). */
    km: doublePrecision("km").notNull(),
    /** Kilometres driven moving on a road whose limit is known. */
    knownKm: doublePrecision("known_km").notNull(),
    /** Kilometres driven over the limit of the road. */
    overKm: doublePrecision("over_km").notNull(),
    /** Toll stations the route went through (an entry and its exit are two). */
    tollStations: integer("toll_stations").notNull().default(0),
    /**
     * Big drops of speed between two reports 20-40 s apart (the pace of a tracker that reports every 30 s): the nearest thing to a harsh
     * braking such a tracker can show, and only an estimate. Null: the hour was stored before this was counted, and is read again.
     */
    hardDrops: integer("hard_drops"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.vehicleId, table.hour] })],
);

/** Each stretch over the limit of the road that lasted (a lone report over it is a GPS blip): the incidents "Stile di guida" lists. */
export const vehicleSpeedingStretches = pgTable(
  "vehicle_speeding_stretches",
  {
    vehicleId: uuid("vehicle_id")
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    /** Where and how fast at the fastest report of the stretch. */
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    peakSpeed: integer("peak_speed").notNull(),
    /** The limit of the road at that report. */
    limitKmh: integer("limit_kmh").notNull(),
    durationS: integer("duration_s").notNull(),
  },
  (table) => [primaryKey({ columns: [table.vehicleId, table.startedAt] })],
);

export type VehicleRoadHourly = typeof vehicleRoadHourly.$inferSelect;
export type VehicleSpeedingStretch = typeof vehicleSpeedingStretches.$inferSelect;
