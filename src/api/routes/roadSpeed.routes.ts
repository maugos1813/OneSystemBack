import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { roadLimitsForPoints } from "../../services/roadSpeed.service.js";
import { requireAuth, requireModule } from "../middlewares/auth.middleware.js";

const AUTH: Array<Record<string, string[]>> = [{ bearerAuth: [] }];

/** A day's route comes thinned to at most 5000 points; this leaves room for a longer period. */
const MAX_POINTS = 6000;

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const bodySchema = z.object({
  // [latitude, longitude] or [latitude, longitude, heading in degrees or null]: the heading only for a vehicle that is moving.
  points: z.array(z.union([z.tuple([latitude, longitude]), z.tuple([latitude, longitude, z.number().min(0).max(360).nullable()])])).max(MAX_POINTS),
});

/**
 * The speed limit of the road under each point of a route, for the Storico. It answers from a map of Italy kept in memory; no
 * vehicle data is read or stored, so there is no área restriction to apply, only the section's own.
 */
export async function roadSpeedRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireAuth);
  app.addHook("preHandler", requireModule("historial"));

  app.post(
    "/road-speed-limits",
    {
      bodyLimit: 512 * 1024,
      schema: {
        tags: ["Positions"],
        summary: "Límite de velocidad de la carretera bajo cada punto de un recorrido (null donde no hay dato)",
        security: AUTH,
      },
    },
    async (request, reply) => {
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      return { limits: roadLimitsForPoints(parsed.data.points) };
    },
  );
}
