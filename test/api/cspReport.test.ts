import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { cspReportRoutes, readViolations, withoutQuery } from "../../src/api/routes/cspReport.routes.js";

/** The browser's reports about what the web app's Content-Security-Policy would block. */
describe("CSP reports", () => {
  it("never keeps a query string (the realtime socket carries its token there)", () => {
    expect(withoutQuery("wss://api.example.com/realtime/positions?token=eyJhbGciOi.secret")).toBe("wss://api.example.com/realtime/positions");
    expect(withoutQuery("inline")).toBe("inline");
    expect(withoutQuery(undefined)).toBeUndefined();
  });

  it("reads the classic report-uri body", () => {
    const [v] = readViolations({
      "csp-report": {
        "document-uri": "https://app.example.com/mappa?x=1",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://evil.example.com/x.js?t=1",
        "source-file": "https://app.example.com/assets/index.js",
        "line-number": 12,
      },
    });
    expect(v).toEqual({
      directive: "script-src-elem",
      blocked: "https://evil.example.com/x.js",
      page: "https://app.example.com/mappa",
      source: "https://app.example.com/assets/index.js",
      line: 12,
    });
  });

  it("reads the Reporting API array and ignores anything else", () => {
    const list = readViolations([
      { type: "csp-violation", body: { documentURL: "https://app.example.com/", effectiveDirective: "connect-src", blockedURL: "https://x.example.com/api" } },
      { type: "deprecation", body: {} },
      "nonsense",
    ]);
    expect(list).toEqual([{ directive: "connect-src", blocked: "https://x.example.com/api", page: "https://app.example.com/", source: undefined, line: undefined }]);
  });

  it("answers 204 to the browser's content type, and to garbage", async () => {
    const app = Fastify();
    await app.register(cspReportRoutes);
    const ok = await app.inject({
      method: "POST",
      url: "/csp-report",
      headers: { "content-type": "application/csp-report" },
      payload: JSON.stringify({ "csp-report": { "effective-directive": "img-src", "blocked-uri": "https://x.example.com/a.png" } }),
    });
    expect(ok.statusCode).toBe(204);
    const junk = await app.inject({ method: "POST", url: "/csp-report", headers: { "content-type": "application/csp-report" }, payload: "{not json" });
    expect(junk.statusCode).toBe(204);
    const big = await app.inject({ method: "POST", url: "/csp-report", headers: { "content-type": "application/csp-report" }, payload: "x".repeat(20_000) });
    expect(big.statusCode).toBe(413);
    await app.close();
  });
});
