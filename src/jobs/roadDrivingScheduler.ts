import { logger } from "../config/logger.js";
import { daysWithoutRoadStats, recomputeRoadStats } from "../services/roadDriving.service.js";

const TICK_MS = 30 * 60_000;
/** Each tick reads again the last two days, so a report that arrived late (a tracker that was offline) still counts. */
const TICK_HOURS = 48;
/** On boot, how far back a day with nothing stored is read: what the stored totals can answer ("Stile di guida" goes up to 31 days). */
const FILL_DAYS = 31;
/** Between vehicles while filling, so the devices reporting in and the app keep their share of the database. */
const FILL_PAUSE_MS = 150;
const DAY_MS = 24 * 3_600_000;

let running = false;

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const to = new Date();
    const result = await recomputeRoadStats(new Date(to.getTime() - TICK_HOURS * 3_600_000), to, { pauseMs: 20 });
    logger.info(result, "Road driving recomputed");
  } finally {
    running = false;
  }
}

/** Reads the days nothing is stored for, newest first (so the recent windows are complete soonest). */
async function fill(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const missing = await daysWithoutRoadStats(FILL_DAYS);
    logger.info({ days: missing.length }, "Road driving fill started");
    for (const day of missing) {
      const result = await recomputeRoadStats(day, new Date(Math.min(day.getTime() + DAY_MS, Date.now())), { pauseMs: FILL_PAUSE_MS });
      logger.info({ day: day.toISOString().slice(0, 10), ...result }, "Road driving day read");
    }
    logger.info("Road driving fill finished");
  } finally {
    running = false;
  }
}

/**
 * Keeps vehicle_road_hourly and vehicle_speeding_stretches up to date: how each vehicle drove against the limit of the road under it,
 * which "Stile di guida" reads its percentages from.
 */
export function startRoadDrivingScheduler(): void {
  const safely = (job: () => Promise<void>, name: string) => job().catch((err) => logger.error({ err }, `${name} failed`));

  setInterval(() => void safely(tick, "Road driving recompute"), TICK_MS);
  logger.info({ everyMinutes: TICK_MS / 60_000 }, "Road driving scheduler started");

  // Right after boot, once positions are queryable and the first reports have settled.
  setTimeout(() => void safely(fill, "Road driving fill"), 90_000);
}
