// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ipKeyGenerator } from "express-rate-limit";
import {
  apiLimiter,
  authLimiter,
  contactFormLimiter,
  exportLimiter,
  globalLimiter,
} from "./rateLimiter";

/**
 * HTTP real contra Express + los middleware exportados, sin DB ni OAuth real.
 * El fixture replica el montaje de index.ts; loopback es el único proxy de confianza
 * del fixture para poder representar distintas IP de cliente con X-Forwarded-For.
 */
const limiters = [globalLimiter, apiLimiter, authLimiter, contactFormLimiter, exportLimiter];
const usedIps = new Set<string>();
let server: Server;
let port: number;
const defaultIp = "198.51.100.10";

type HttpResult = {
  status: number;
  headers: IncomingHttpHeaders;
  body: { error?: string; retryAfter?: number; ok?: boolean };
};

async function startHttpFixture(trustProxy: string | boolean = "loopback") {
  const app = express();
  app.set("trust proxy", trustProxy);
  app.use(globalLimiter);
  app.use("/api/oauth", authLimiter);
  app.use("/api/trpc", apiLimiter);
  app.use("/api/contact", contactFormLimiter);
  app.use("/api/export", exportLimiter);

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/probe", (_req, res) => res.json({ ok: true }));
  app.get("/api/trpc/:procedure", (_req, res) => res.json({ ok: true }));
  app.get("/api/oauth/callback", (req, res) => {
    if (req.query.result === "fail") return res.status(401).json({ error: "Invalid credentials" });
    if (req.query.result === "redirect") return res.redirect("/dashboard");
    return res.json({ ok: true });
  });
  app.get(["/api/contact", "/api/export"], (_req, res) => res.json({ ok: true }));
  app.get(["/", "/dashboard", "/apiary", "/assets/app.js", "/favicon.ico"], (_req, res) => res.send("asset"));

  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
}

function get(path: string, ip = defaultIp, headers: Record<string, string> = {}): Promise<HttpResult> {
  usedIps.add(ip);
  // Also track the real socket IP for the fixture with trust proxy disabled.
  usedIps.add("127.0.0.1");
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers: { "x-forwarded-for": ip, ...headers },
      agent: false,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        const body = res.headers["content-type"]?.includes("application/json") ? JSON.parse(text) : {};
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("HTTP fixture timed out")));
    req.end();
  });
}

async function repeat(path: string, count: number, expectedStatus = 200, ip = defaultIp) {
  let result: HttpResult | undefined;
  for (let index = 0; index < count; index++) {
    result = await get(path, ip);
    expect(result.status, `Solicitud ${index + 1} de ${count}: ${path}`).toBe(expectedStatus);
  }
  return result!;
}

function expectBlocked(result: HttpResult, limit: number, windowSeconds: number, message: string) {
  expect(result.status).toBe(429);
  expect(result.headers["ratelimit-limit"]).toBe(String(limit));
  expect(result.headers["ratelimit-remaining"]).toBe("0");
  expect(result.headers["x-ratelimit-limit"]).toBeUndefined();
  expect(result.headers["ratelimit-policy"]).toBe(`${limit};w=${windowSeconds}`);
  const retryAfter = Number(result.headers["retry-after"]);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(windowSeconds);
  expect(result.body.retryAfter).toBe(retryAfter);
  expect(result.body.error).toContain(message);
}

beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "production");
  await startHttpFixture();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  for (const ip of usedIps) {
    for (const limiter of limiters) await limiter.resetKey(ipKeyGenerator(ip));
  }
  usedIps.clear();
  vi.unstubAllEnvs();
});

describe("Rate limiting real en producción", () => {
  it("permite más de 20 auth.me después de cargar y consultar el dashboard", async () => {
    await repeat("/assets/app.js", 30);
    await repeat("/api/trpc/dashboard.summary", 35);
    const last = await repeat("/api/trpc/auth.me", 40);
    expect(last.headers["ratelimit-limit"]).toBe("120");
    expect(last.headers["ratelimit-remaining"]).toBe("45");
  });

  it.each([
    { name: "global", path: "/api/probe", limit: 300, window: 60, allowed: 200, message: "1 minuto" },
    { name: "API (auth.me no está exento)", path: "/api/trpc/auth.me", limit: 120, window: 60, allowed: 200, message: "1 minuto" },
    { name: "auth", path: "/api/oauth/callback?result=fail", limit: 30, window: 900, allowed: 401, message: "15 minutos" },
    { name: "contacto", path: "/api/contact", limit: 3, window: 3600, allowed: 200, message: "1 hora" },
    { name: "exportación", path: "/api/export", limit: 10, window: 600, allowed: 200, message: "10 minutos" },
  ])("$name permite N solicitudes y devuelve 429 + Retry-After en N+1", async ({ path, limit, window, allowed, message }) => {
    const lastAllowed = await repeat(path, limit, allowed);
    expect(lastAllowed.headers["ratelimit-limit"]).toBe(String(limit));
    expect(lastAllowed.headers["ratelimit-remaining"]).toBe("0");
    expect(lastAllowed.headers["retry-after"]).toBeUndefined();
    expectBlocked(await get(path), limit, window, message);
  });

  it("assets, HTML, prefijos ajenos y health (query, mayúsculas, barra final) no consumen el global", async () => {
    const excluded = ["/assets/app.js", "/favicon.ico", "/dashboard", "/apiary", "/api/health?probe=1", "/API/HEALTH", "/api/health/"];
    for (let count = 0; count < 315; count++) {
      const result = await get(excluded[count % excluded.length]);
      expect(result.status).toBe(200);
      expect(result.headers["ratelimit-limit"]).toBeUndefined();
    }
    const firstApi = await get("/api/probe");
    expect(firstApi.headers["ratelimit-remaining"]).toBe("299");
    await repeat("/api/probe", 299);
    expectBlocked(await get("/api/probe"), 300, 60, "1 minuto");
    for (const path of excluded) expect((await get(path)).status).toBe(200);
  });

  it("la ruta /api sin sufijo también está protegida por el global", async () => {
    const result = await get("/api");
    expect(result.status).toBe(404);
    expect(result.headers["ratelimit-limit"]).toBe("300");
    expect(result.headers["ratelimit-remaining"]).toBe("299");
  });

  it("todas las consultas tRPC comparten el contador por IP", async () => {
    await repeat("/api/trpc/dashboard.summary", 120);
    expectBlocked(await get("/api/trpc/auth.me"), 120, 60, "1 minuto");
  });

  it("separa contadores de distintas IP IPv4", async () => {
    await repeat("/api/trpc/auth.me", 120, 200, "198.51.100.20");
    expect((await get("/api/trpc/auth.me", "198.51.100.20")).status).toBe(429);
    const otherIp = await get("/api/trpc/auth.me", "198.51.100.21");
    expect(otherIp.status).toBe(200);
    expect(otherIp.headers["ratelimit-remaining"]).toBe("119");
  });

  it("maneja IPv6 agrupando su /56 y separando subredes distintas", async () => {
    await repeat("/api/trpc/auth.me", 120, 200, "2001:db8:1234:5600::1");
    expect((await get("/api/trpc/auth.me", "2001:db8:1234:56ff::2")).status).toBe(429);
    const otherSubnet = await get("/api/trpc/auth.me", "2001:db8:1234:5700::1");
    expect(otherSubnet.status).toBe(200);
    expect(otherSubnet.headers["ratelimit-remaining"]).toBe("119");
  });

  it("no permite evadir el contador cambiando cookie, token o User-Agent", async () => {
    await repeat("/api/contact", 3);
    expectBlocked(await get("/api/contact", defaultIp, {
      "user-agent": "another-client",
      cookie: "session=client-controlled-value",
      authorization: "Bearer client-controlled-value",
      "x-client-id": "another-client",
    }), 3, 3600, "1 hora");
  });

  it("no acepta X-Forwarded-For de un origen que Express no considera proxy de confianza", async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await startHttpFixture(false);
    await repeat("/api/contact", 3, 200, "198.51.100.30");
    expectBlocked(await get("/api/contact", "198.51.100.31"), 3, 3600, "1 hora");
  });

  it("descuenta éxitos y redirects de auth, pero conserva 30 fallos/15 min en producción", async () => {
    await repeat("/api/oauth/callback", 40);
    await repeat("/api/oauth/callback?result=redirect", 40, 302);
    const firstFailure = await get("/api/oauth/callback?result=fail");
    expect(firstFailure.status).toBe(401);
    expect(firstFailure.headers["ratelimit-remaining"]).toBe("29");
    await repeat("/api/oauth/callback?result=fail", 29, 401);
    expectBlocked(await get("/api/oauth/callback"), 30, 900, "15 minutos");
  });

  it("cuenta peticiones concurrentes sin conceder más de N", async () => {
    const results = await Promise.all(Array.from({ length: 11 }, () => get("/api/export")));
    expect(results.filter((result) => result.status === 200)).toHaveLength(10);
    expect(results.filter((result) => result.status === 429)).toHaveLength(1);
    expectBlocked(results.find((result) => result.status === 429)!, 10, 600, "10 minutos");
  });

  it("Retry-After y el cuerpo reflejan el tiempo restante, y la ventana de API se renueva", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    await repeat("/api/trpc/auth.me", 120);
    clock.mockReturnValue(now + 30_000);
    const blocked = await get("/api/trpc/auth.me");
    expectBlocked(blocked, 120, 60, "1 minuto");
    expect(blocked.body.retryAfter).toBe(30);
    clock.mockReturnValue(now + 60_001);
    const renewed = await get("/api/trpc/auth.me");
    expect(renewed.status).toBe(200);
    expect(renewed.headers["ratelimit-remaining"]).toBe("119");
  });

  it.each([
    { name: "global", path: "/api/probe", count: 301, status: 200 },
    { name: "API", path: "/api/trpc/auth.me", count: 121, status: 200 },
    { name: "auth", path: "/api/oauth/callback?result=fail", count: 31, status: 401 },
    { name: "contacto", path: "/api/contact", count: 4, status: 200 },
    { name: "exportación", path: "/api/export", count: 11, status: 200 },
  ])("$name se omite en desarrollo y vuelve a proteger en producción", async ({ path, count, status }) => {
    vi.stubEnv("NODE_ENV", "development");
    const result = await repeat(path, count, status);
    expect(result.headers["ratelimit-limit"]).toBeUndefined();
    vi.stubEnv("NODE_ENV", "production");
    const firstProduction = await get(path);
    expect(firstProduction.status).toBe(status);
    expect(firstProduction.headers["ratelimit-remaining"]).toBe(String(count - 2));
    await repeat(path, count - 2, status);
    expect((await get(path)).status).toBe(429);
  });
});
