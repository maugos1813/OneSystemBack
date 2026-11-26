import type { FastifyInstance } from "fastify";
import { clientAddress } from "../middlewares/loginRateLimit.js";
import { FixedWindowLimiter } from "../middlewares/rateLimit.js";

/**
 * Where browsers report what the web app's Content-Security-Policy would block (vercel.json, first in Report-Only mode). Each report
 * becomes one warning in the logs, so the policy can be tightened without breaking a page nobody had tested. Public by nature (the
 * browser sends it, without a session), so it is small, capped per address and overall, and never stores anything.
 */
const perAddress = new FixedWindowLimiter(20, 60_000);
const overall = new FixedWindowLimiter(300, 60_000);

/** Only the origin and path of a URL: query strings can carry tokens (the realtime socket's does). */
export function withoutQuery(url: unknown): string | undefined {
  if (typeof url !== "string" || url.length === 0) return undefined;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url.slice(0, 100); // "inline", "eval", "data", "blob", "self"…
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`.slice(0, 300);
  } catch {
    return undefined;
  }
}

interface Violation {
  directive?: string;
  blocked?: string;
  page?: string;
  source?: string;
  line?: number;
}

/** Both report shapes: the classic `report-uri` body and the Reporting API's array. */
export function readViolations(body: unknown): Violation[] {
  const items = Array.isArray(body) ? body : [body];
  const out: Violation[] = [];
  for (const item of items.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const classic = record["csp-report"] as Record<string, unknown> | undefined;
    const modern = record.type === "csp-violation" ? (record.body as Record<string, unknown> | undefined) : undefined;
    const r = classic ?? modern;
    if (!r) continue;
    out.push({
      directive: String(r["effective-directive"] ?? r.effectiveDirective ?? r["violated-directive"] ?? "").slice(0, 60) || undefined,
      blocked: withoutQuery(r["blocked-uri"] ?? r.blockedURL),
      page: withoutQuery(r["document-uri"] ?? r.documentURL),
      source: withoutQuery(r["source-file"] ?? r.sourceFile),
      line: typeof (r["line-number"] ?? r.lineNumber) === "number" ? (r["line-number"] ?? r.lineNumber) as number : undefined,
    });
  }
  return out;
}

export async function cspReportRoutes(app: FastifyInstance): Promise<void> {
  // Browsers post these with their own content types; parse them as JSON, small.
  app.addContentTypeParser(["application/csp-report", "application/reports+json"], { parseAs: "string", bodyLimit: 16 * 1024 }, (_req, body, done) => {
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(null, null);
    }
  });

  app.post("/csp-report", { bodyLimit: 16 * 1024, schema: { hide: true } }, async (request, reply) => {
    if (perAddress.hit(clientAddress(request)).allowed && overall.hit("all").allowed) {
      for (const violation of readViolations(request.body)) request.log.warn({ csp: violation }, "[csp] the web app's policy would block this");
    }
    return reply.code(204).send();
  });
}
