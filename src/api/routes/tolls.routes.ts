import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getPositionHistory } from "../../services/position.service.js";
import { tollHitsOfRoute } from "../../services/tollDetection.service.js";
import { getVehicleForOrg } from "../../services/vehicle.service.js";
import { getVehicleDeviceWindows } from "../../services/vehicleAssignment.service.js";
import { listTollMonths, listTollPassages, setTollPassageFlagged } from "../../services/toll.service.js";
import { requireAuth, requireModule, requireRole } from "../middlewares/auth.middleware.js";

const DEFAULT_RANGE_MS = 7 * 24 * 60 * 60 * 1000;

const filterFields = {
  vehicleId: z.string().uuid().optional(),
  fleetGroup: z.string().max(50).optional(),
  flaggedOnly: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
};

const monthsQuerySchema = z.object(filterFields);

const listQuerySchema = z.object({
  ...filterFields,
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const routeQuerySchema = z.object({
  from: z.coerce.date(),
  to: z.coerce.date().optional(),
});

const flagSchema = z.object({ flagged: z.boolean() });

const AUTH: Array<Record<string, string[]>> = [{ bearerAuth: [] }];
// Deciding which passages count as unauthorized is an owner/admin call, like the other
// org-wide settings.
const MANAGE_TOLLS = requireRole("owner", "admin");

export async function tollsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireAuth);
  app.addHook("preHandler", requireModule("peajes"));

  app.get(
    "/tolls/months",
    {
      schema: {
        tags: ["Tolls"],
        summary: "Totales de pasos por peaje agrupados por mes (sin cargar los pasos)",
        security: AUTH,
        querystring: {
          type: "object",
          properties: {
            vehicleId: { type: "string", format: "uuid" },
            fleetGroup: { type: "string" },
            flaggedOnly: { type: "string", enum: ["true", "false"] },
          },
        },
      },
    },
    async (request, reply) => {
      const parsed = monthsQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      return listTollMonths({ ...parsed.data, orgId: request.user.orgId, allowedArea: request.user.allowedArea });
    },
  );

  app.get(
    "/tolls/passages",
    {
      schema: {
        tags: ["Tolls"],
        summary: "Pasos por peaje detectados, por mes (month=YYYY-MM) o rango (últimos 7 días por defecto)",
        security: AUTH,
        querystring: {
          type: "object",
          properties: {
            vehicleId: { type: "string", format: "uuid" },
            fleetGroup: { type: "string" },
            month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$" },
            from: { type: "string", format: "date-time" },
            to: { type: "string", format: "date-time" },
            flaggedOnly: { type: "string", enum: ["true", "false"] },
            limit: { type: "integer", minimum: 1, maximum: 500 },
            offset: { type: "integer", minimum: 0 },
          },
        },
      },
    },
    async (request, reply) => {
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      return listTollPassages({
        ...parsed.data,
        orgId: request.user.orgId,
        allowedArea: request.user.allowedArea,
        from: parsed.data.from ?? (parsed.data.month ? undefined : new Date(Date.now() - DEFAULT_RANGE_MS)),
      });
    },
  );

  // The tolls of one route (what Storico shows), found from the vehicle's own positions in the range. It is a /vehicles/:id route so that,
  // for OneSystec's people, it is carried out on the client that owns the vehicle (see scopeToOwningClient), like the vehicle's positions.
  app.get(
    "/vehicles/:id/tolls",
    {
      schema: {
        tags: ["Tolls"],
        summary: "Peajes por los que pasó un vehículo en un rango, calculados de su recorrido",
        security: AUTH,
        querystring: {
          type: "object",
          required: ["from"],
          properties: {
            from: { type: "string", format: "date-time" },
            to: { type: "string", format: "date-time" },
          },
        },
      },
    },
    async (request, reply) => {
      const id = z.string().uuid().safeParse((request.params as { id: string }).id);
      const parsed = routeQuerySchema.safeParse(request.query);
      if (!id.success || !parsed.success) return reply.code(400).send({ error: "Invalid vehicle or range" });
      const vehicle = await getVehicleForOrg(request.user.orgId, id.data, request.user.allowedArea);
      if (!vehicle) return reply.code(404).send({ error: "Vehicle not found" });
      const windows = await getVehicleDeviceWindows(vehicle.id, vehicle.deviceId);
      if (windows.length === 0) return [];

      const history = await getPositionHistory({ windows, from: parsed.data.from, to: parsed.data.to, limit: 5000 });
      const hits = await tollHitsOfRoute(history.map((p) => ({ lat: p.lat, lng: p.lng, ts: p.ts, speed: p.speed })));
      return hits.map((hit) => ({
        id: `${hit.plaza.id}:${hit.ts.getTime()}`,
        ts: hit.ts,
        confirmed: hit.confirmed,
        plazaId: hit.plaza.id,
        plazaName: hit.plaza.name,
        operator: hit.plaza.operator,
        lat: hit.plaza.lat,
        lng: hit.plaza.lng,
      }));
    },
  );

  app.patch(
    "/tolls/passages/:id",
    {
      preHandler: MANAGE_TOLLS,
      schema: {
        tags: ["Tolls"],
        summary: "Marcar o desmarcar un paso por peaje como indebido (owner/admin)",
        security: AUTH,
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = flagSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      const updated = await setTollPassageFlagged(
        request.user.orgId,
        id,
        parsed.data.flagged,
        request.user.allowedArea,
      );
      if (!updated) return reply.code(404).send({ error: "Toll passage not found" });
      return { id, flagged: parsed.data.flagged };
    },
  );
}
