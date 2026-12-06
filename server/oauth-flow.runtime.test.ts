// @vitest-environment node

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import type { sdk as realSdk } from "./_core/sdk";
import type { upsertUser as realUpsertUser } from "./db";
import type { ExchangeTokenResponse, GetUserInfoResponse } from "./_core/types/manusTypes";

// Type-only imports above do not evaluate DB, Axios clients or JWT signing.
// Both module factories replace the complete runtime dependencies consumed by OAuth;
// they deliberately never call importActual. The routes and cookie helper stay real.
type OAuthSdk = Pick<typeof realSdk, "exchangeCodeForToken" | "getUserInfo" | "createSessionToken">;
const mocks = vi.hoisted(() => ({
  exchangeCodeForToken: vi.fn<OAuthSdk["exchangeCodeForToken"]>(),
  getUserInfo: vi.fn<OAuthSdk["getUserInfo"]>(),
  createSessionToken: vi.fn<OAuthSdk["createSessionToken"]>(),
  upsertUser: vi.fn<typeof realUpsertUser>(),
}));

vi.mock("./db", () => ({ upsertUser: mocks.upsertUser }));
vi.mock("./_core/sdk", () => ({
  sdk: {
    exchangeCodeForToken: mocks.exchangeCodeForToken,
    getUserInfo: mocks.getUserInfo,
    createSessionToken: mocks.createSessionToken,
  } satisfies OAuthSdk,
}));
vi.mock("./_core/env", () => ({
  ENV: {
    appId: "runtime-only-app-id",
    cookieSecret: "runtime-only-placeholder-not-used-for-signing",
    databaseUrl: "",
    oAuthServerUrl: "https://oauth-sdk.example.invalid",
    ownerOpenId: "runtime-only-owner",
    isProduction: false,
    forgeApiUrl: "",
    forgeApiKey: "",
    appPublicUrl: "https://different-production.example.invalid",
  },
}));

import { registerOAuthRoutes } from "./_core/oauth";

/**
 * Integration at the HTTP boundary, not production/browser E2E.
 * Only 127.0.0.1 receives traffic. node:http does not follow Location headers,
 * so even the synthetic portal URL is never contacted. No DB or SDK is loaded.
 * trust proxy mirrors index.ts; proxy policy itself is outside this suite.
 */
const portalOrigin = "https://oauth-portal.example.invalid";
const publicOrigin = "https://preview.example.invalid:8443";
const proxyHeaders = {
  host: "internal.example.invalid:3000",
  "x-forwarded-host": "preview.example.invalid:8443, proxy.example.invalid:8080",
  "x-forwarded-proto": "https, http",
};
const fakeCode = "runtime-only-auth-code";
const fakeSession = "runtime-only-session-token";
const tokenResponse: ExchangeTokenResponse = {
  accessToken: "runtime-only-access-token",
  tokenType: "Bearer",
  expiresIn: 3600,
  scope: "profile",
  idToken: "runtime-only-id-token",
};
const userInfo: GetUserInfoResponse = {
  openId: "runtime-only-open-id",
  projectId: "runtime-only-app-id",
  name: "Usuario de prueba",
  email: "runtime-user@example.invalid",
  platform: "google",
  loginMethod: "email",
};

type HttpResult = {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
};

let server: Server | undefined;
let port: number;

function get(path: string, headers: Record<string, string | undefined> = {}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers,
      agent: false,
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(3000, () => req.destroy(new Error("Local OAuth HTTP fixture timed out")));
    req.end();
  });
}

function callbackPath(state: string, route = "/api/oauth/callback"): string {
  return `${route}?${new URLSearchParams({ code: fakeCode, state })}`;
}

function encodedState(returnPath = "/dashboard"): string {
  return Buffer.from(returnPath).toString("base64");
}

function expectRedirect(result: HttpResult, location: string): void {
  expect(result.status).toBe(302);
  expect(result.headers.location).toBe(location);
  expect(result.headers.location).toMatch(/^\/(?!\/)/);
  expect(result.headers.location).not.toMatch(/[\\\u0000-\u001f\u007f-\u009f]/);
  expect(new URL(result.headers.location!, publicOrigin).origin).toBe(publicOrigin);
  // This checks the wire-level destination only, not rendering of /login-error.
  expect(result.headers.location).not.toMatch(/^\/(?:api\/oauth|manus-oauth)\/callback(?:[?#]|$)/);
}

function expectFriendlyError(result: HttpResult, reason: string): void {
  expectRedirect(result, `/login-error?reason=${reason}`);
  expect(result.headers["set-cookie"]).toBeUndefined();
  expect(result.headers.location).not.toContain("/api/oauth/login");
  expect(result.headers.location).not.toContain("/app-auth");
}

function expectCookie(result: HttpResult, secure = true): void {
  const cookies = result.headers["set-cookie"];
  expect(cookies).toHaveLength(1);
  const cookie = cookies?.[0] ?? "";
  expect(cookie.split("; ")[0]).toBe(`${COOKIE_NAME}=${fakeSession}`);
  const attributes = cookie.split("; ").slice(1);
  expect(attributes).toContain("Path=/");
  expect(attributes).toContain("HttpOnly");
  expect(attributes).toContain("SameSite=None");
  expect(attributes.includes("Secure")).toBe(secure);
  expect(attributes).toContain(`Max-Age=${ONE_YEAR_MS / 1000}`);
  expect(attributes.some(attribute => attribute.startsWith("Expires="))).toBe(true);
  // Host-only cookie: it must not be scoped to APP_PUBLIC_URL or a public suffix.
  expect(attributes.some(attribute => attribute.startsWith("Domain="))).toBe(false);
}

function expectNoCallbackWork(): void {
  expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled();
  expect(mocks.getUserInfo).not.toHaveBeenCalled();
  expect(mocks.upsertUser).not.toHaveBeenCalled();
  expect(mocks.createSessionToken).not.toHaveBeenCalled();
}

beforeAll(async () => {
  const app = express();
  app.set("trust proxy", true);
  registerOAuthRoutes(app);
  server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => {
      server!.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local TCP listener");
  port = (address as AddressInfo).port;
});

beforeEach(() => {
  vi.resetAllMocks();
  // Never read real portal, application ID, database or signing credentials.
  vi.stubEnv("VITE_OAUTH_PORTAL_URL", `${portalOrigin}/`);
  vi.stubEnv("VITE_APP_ID", "runtime-only-app-id");
  vi.stubEnv("APP_PUBLIC_URL", "https://different-production.example.invalid");
  vi.stubEnv("OAUTH_SERVER_URL", "https://oauth-sdk.example.invalid");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("JWT_SECRET", "runtime-only-placeholder-not-used-for-signing");
  mocks.exchangeCodeForToken.mockResolvedValue({ ...tokenResponse });
  mocks.getUserInfo.mockResolvedValue({ ...userInfo });
  mocks.upsertUser.mockResolvedValue(undefined);
  mocks.createSessionToken.mockResolvedValue(fakeSession);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  if (server?.listening) {
    const fixture = server;
    await new Promise<void>((resolve, reject) => {
      fixture.close(error => error ? reject(error) : resolve());
      fixture.closeAllConnections();
    });
  }
});

describe("OAuth runtime: inicio HTTP real", () => {
  it("usa el origen real de la solicitud aunque APP_PUBLIC_URL sea distinto", async () => {
    const returnTo = "/dashboard?tab=equipo";
    const result = await get(`/api/oauth/login?${new URLSearchParams({ returnTo })}`);
    expect(result.status).toBe(302);
    const loginUrl = new URL(result.headers.location!);
    expect(loginUrl.origin).toBe(portalOrigin);
    expect(loginUrl.pathname).toBe("/app-auth");
    expect(loginUrl.searchParams.get("appId")).toBe("runtime-only-app-id");
    expect(loginUrl.searchParams.get("responseType")).toBe("code");
    expect(loginUrl.searchParams.get("redirectUri")).toBe(`http://127.0.0.1:${port}/api/oauth/callback`);
    expect(Buffer.from(loginUrl.searchParams.get("state")!, "base64").toString()).toBe(returnTo);
    expect(result.headers["set-cookie"]).toBeUndefined();
    expectNoCallbackWork();
  });

  it.each([
    { proto: " https , http ", expectedOrigin: publicOrigin },
    { proto: "http, https", expectedOrigin: "http://preview.example.invalid:8443" },
  ])("usa el primer forwarded host/proto ($proto) en inicio y exchange", async ({ proto, expectedOrigin }) => {
    const headers = { ...proxyHeaders, "x-forwarded-host": " preview.example.invalid:8443 , proxy.example.invalid:8080 ", "x-forwarded-proto": proto };
    const result = await get("/api/oauth/login", headers);
    expect(result.status).toBe(302);
    const loginUrl = new URL(result.headers.location!);
    const redirectUri = loginUrl.searchParams.get("redirectUri");
    expect(redirectUri).toBe(`${expectedOrigin}/api/oauth/callback`);
    expect(Buffer.from(loginUrl.searchParams.get("state")!, "base64").toString()).toBe("/");
    expectNoCallbackWork();
    const callback = await get(callbackPath(loginUrl.searchParams.get("state")!), headers);
    expectRedirect(callback, "/");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, redirectUri);
    expectCookie(callback);
  });
});

describe("OAuth runtime: callback exitoso y cookie real", () => {
  it("exchange canonical, upsert y token antes de emitir cookie y redirect interno", async () => {
    const returnTo = "/dashboard?tab=equipo#resumen";
    const result = await get(callbackPath(encodedState(returnTo)), proxyHeaders);
    expectRedirect(result, returnTo);
    expect(new URL(result.headers.location!, publicOrigin).origin).toBe(publicOrigin);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, `${publicOrigin}/api/oauth/callback`);
    expect(mocks.getUserInfo).toHaveBeenCalledTimes(1);
    expect(mocks.getUserInfo).toHaveBeenCalledWith(tokenResponse.accessToken);
    expect(mocks.upsertUser).toHaveBeenCalledTimes(1);
    expect(mocks.upsertUser).toHaveBeenCalledWith({
      openId: userInfo.openId,
      name: userInfo.name,
      email: userInfo.email,
      loginMethod: userInfo.loginMethod,
      lastSignedIn: expect.any(Date),
      departamento: "",
    });
    expect(mocks.createSessionToken).toHaveBeenCalledTimes(1);
    expect(mocks.createSessionToken).toHaveBeenCalledWith(userInfo.openId, {
      name: userInfo.name,
      expiresInMs: ONE_YEAR_MS,
    });
    expect(mocks.exchangeCodeForToken.mock.invocationCallOrder[0]).toBeLessThan(mocks.getUserInfo.mock.invocationCallOrder[0]);
    expect(mocks.getUserInfo.mock.invocationCallOrder[0]).toBeLessThan(mocks.upsertUser.mock.invocationCallOrder[0]);
    expect(mocks.upsertUser.mock.invocationCallOrder[0]).toBeLessThan(mocks.createSessionToken.mock.invocationCallOrder[0]);
    expectCookie(result);
  });

  it("el alias /manus-oauth/callback intercambia usando /api/oauth/callback canonical", async () => {
    const result = await get(callbackPath(encodedState("/courses"), "/manus-oauth/callback"), proxyHeaders);
    expectRedirect(result, "/courses");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, `${publicOrigin}/api/oauth/callback`);
    expect(mocks.upsertUser).toHaveBeenCalledOnce();
    expect(mocks.createSessionToken).toHaveBeenCalledOnce();
    expectCookie(result);
  });

  it.each([
    { label: "HTTP local", headers: { host: "localhost" }, origin: "http://localhost", secure: false },
    { label: "HTTPS local por proxy", headers: { host: "localhost", "x-forwarded-proto": "https" }, origin: "https://localhost", secure: true },
    { label: "host público detrás de TLS sin forwarded proto", headers: { host: "preview.example.invalid" }, origin: "http://preview.example.invalid", secure: true },
  ])("respeta las opciones vigentes de cookie: $label", async ({ headers, origin, secure }) => {
    const result = await get(callbackPath(encodedState()), headers);
    expectRedirect(result, "/dashboard");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, `${origin}/api/oauth/callback`);
    expectCookie(result, secure);
  });

  it("aplica fallbacks del contrato cuando faltan datos opcionales del usuario", async () => {
    mocks.getUserInfo.mockResolvedValue({ openId: userInfo.openId, projectId: userInfo.projectId, name: "", platform: "google" });
    const result = await get(callbackPath(encodedState()), proxyHeaders);
    expectRedirect(result, "/dashboard");
    expect(mocks.upsertUser).toHaveBeenCalledTimes(1);
    expect(mocks.upsertUser).toHaveBeenCalledWith({
      openId: userInfo.openId,
      name: null,
      email: null,
      loginMethod: "google",
      lastSignedIn: expect.any(Date),
      departamento: "",
    });
    expect(mocks.createSessionToken).toHaveBeenCalledTimes(1);
    expect(mocks.createSessionToken).toHaveBeenCalledWith(userInfo.openId, { name: "", expiresInMs: ONE_YEAR_MS });
    expectCookie(result);
  });
});

describe("OAuth runtime: errores amistosos sin relogin automático", () => {
  it.each([
    { label: "sin parámetros", query: "" },
    { label: "sin state", query: `?code=${fakeCode}` },
    { label: "sin code", query: `?state=${encodedState()}` },
    { label: "code vacío", query: `?code=&state=${encodedState()}` },
    { label: "state vacío", query: `?code=${fakeCode}&state=` },
    { label: "code repetido no escalar", query: `?code=one&code=two&state=${encodedState()}` },
    { label: "state repetido no escalar", query: `?code=${fakeCode}&state=one&state=two` },
  ])("params missing: $label", async ({ query }) => {
    const result = await get(`/api/oauth/callback${query}`, proxyHeaders);
    expectFriendlyError(result, "missing_params");
    expectNoCallbackWork();
  });

  it.each([
    { label: "código expirado", error: new Error("Authorization code expired") },
    { label: "SDK 401", error: { response: { status: 401, data: { message: "Unauthorized" } } } },
  ])("$label termina en login-error sin reiniciar el flujo", async ({ error }) => {
    mocks.exchangeCodeForToken.mockRejectedValue(error);
    const result = await get(callbackPath(encodedState()), proxyHeaders);
    expectFriendlyError(result, "code_expired");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledOnce();
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.upsertUser).not.toHaveBeenCalled();
    expect(mocks.createSessionToken).not.toHaveBeenCalled();
  });

  it("el alias también maneja SDK 401 sin relogin ni cookie", async () => {
    mocks.exchangeCodeForToken.mockRejectedValue({ response: { status: 401, data: { message: "Unauthorized" } } });
    const result = await get(callbackPath(encodedState(), "/manus-oauth/callback"), proxyHeaders);
    expectFriendlyError(result, "code_expired");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, `${publicOrigin}/api/oauth/callback`);
    expect(mocks.upsertUser).not.toHaveBeenCalled();
    expect(mocks.createSessionToken).not.toHaveBeenCalled();
  });

  it("un timeout SDK rechazado produce exchange_failed sin cookie", async () => {
    // Inject the transport rejection; no real portal call or 30-second timer.
    mocks.exchangeCodeForToken.mockRejectedValue(Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED" }));
    const result = await get(callbackPath(encodedState()), proxyHeaders);
    expectFriendlyError(result, "exchange_failed");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledOnce();
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
    expect(mocks.upsertUser).not.toHaveBeenCalled();
    expect(mocks.createSessionToken).not.toHaveBeenCalled();
  });

  it("un rechazo de DB produce exchange_failed antes de firmar o emitir cookie", async () => {
    mocks.upsertUser.mockRejectedValue(new Error("Synthetic database write failure"));
    const result = await get(callbackPath(encodedState()), proxyHeaders);
    expectFriendlyError(result, "exchange_failed");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledOnce();
    expect(mocks.getUserInfo).toHaveBeenCalledOnce();
    expect(mocks.upsertUser).toHaveBeenCalledOnce();
    expect(mocks.createSessionToken).not.toHaveBeenCalled();
  });

  it("una respuesta SDK sin openId no persiste ni crea cookie", async () => {
    mocks.getUserInfo.mockResolvedValue({ ...userInfo, openId: "" });
    const result = await get(callbackPath(encodedState()), proxyHeaders);
    expectFriendlyError(result, "missing_openid");
    expect(mocks.getUserInfo).toHaveBeenCalledOnce();
    expect(mocks.upsertUser).not.toHaveBeenCalled();
    expect(mocks.createSessionToken).not.toHaveBeenCalled();
  });
});

describe("OAuth runtime: state y destino posterior al login", () => {
  it.each([
    { label: "base64 malformado", state: "%%%not-base64%%%" },
    { label: "texto sin ruta", state: encodedState("not-a-path") },
    { label: "callback canonical como ruta", state: encodedState("/api/oauth/callback") },
    { label: "callback alias como ruta", state: encodedState("/manus-oauth/callback") },
    { label: "URL relativa al protocolo", state: btoa("//evil.example.invalid") },
    { label: "URL con tres barras", state: btoa("///evil.example.invalid") },
    { label: "barra y backslash", state: btoa("/\\evil.example.invalid") },
    { label: "backslash inicial", state: btoa("\\evil.example.invalid") },
    { label: "backslash dentro de ruta", state: btoa("/dashboard\\evil") },
    { label: "control NUL", state: btoa("/dashboard\u0000") },
    { label: "control TAB entre barras", state: btoa("/\t/evil.example.invalid") },
    { label: "control LF entre barras", state: btoa("/\n/evil.example.invalid") },
    { label: "control CR entre barras", state: btoa("/\r/evil.example.invalid") },
    { label: "control unit separator", state: btoa("/dashboard\u001f") },
    { label: "control DEL", state: btoa("/dashboard\u007f") },
    { label: "control C1", state: btoa("/dashboard\u0085") },
    { label: "callback canonical con query", state: btoa("/api/oauth/callback?code=old") },
    { label: "callback alias con query", state: btoa("/manus-oauth/callback?code=old") },
    { label: "callback canonical con hash", state: btoa("/api/oauth/callback#old") },
    { label: "callback alias con query y hash", state: btoa("/manus-oauth/callback?code=old#fragment") },
    { label: "callback canonical con barra final", state: btoa("/api/oauth/callback/?code=old") },
    { label: "callback alias con mayúsculas", state: btoa("/MANUS-OAUTH/CALLBACK#old") },
    { label: "callback canonical tras normalizar segmentos", state: btoa("/dashboard/../api/oauth/callback?code=old") },
    { label: "callback canonical en URL antigua", state: encodedState("https://old.example.invalid/api/oauth/callback?code=old") },
    { label: "callback alias en URL antigua", state: encodedState("http://old.example.invalid/manus-oauth/callback") },
    { label: "callback alias en URL antigua con query y hash", state: btoa("https://old.example.invalid/manus-oauth/callback?code=old#fragment") },
    { label: "URL antigua con pathname de doble barra", state: btoa("https://external.example.invalid//evil.example.invalid") },
    { label: "URL antigua HTTP con pathname de doble barra", state: btoa("http://external.example.invalid//evil.example.invalid") },
    { label: "URL antigua con backslash", state: btoa("https://external.example.invalid/\\evil.example.invalid") },
    { label: "URL antigua con control eliminado por URL", state: btoa("https://external.example.invalid/dash\tboard") },
  ])("$label usa fallback / y nunca vuelve al callback", async ({ state }) => {
    const result = await get(callbackPath(state), proxyHeaders);
    expectRedirect(result, "/");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledTimes(1);
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, `${publicOrigin}/api/oauth/callback`);
    expect(mocks.upsertUser).toHaveBeenCalledOnce();
    expect(mocks.createSessionToken).toHaveBeenCalledOnce();
    expectCookie(result);
  });

  it.each([
    "//evil.example.invalid",
    "/\\evil.example.invalid",
    "https://external.example.invalid//evil.example.invalid",
  ])("inicio conserva state base64 legacy pero callback bloquea returnTo %s", async (returnTo) => {
    const login = await get(`/api/oauth/login?${new URLSearchParams({ returnTo })}`, proxyHeaders);
    expect(login.status).toBe(302);
    const loginUrl = new URL(login.headers.location!);
    expect(loginUrl.origin).toBe(portalOrigin);
    expect(loginUrl.pathname).toBe("/app-auth");
    expect(loginUrl.searchParams.get("state")).toBe(btoa(returnTo));
    expect(loginUrl.searchParams.get("redirectUri")).toBe(`${publicOrigin}/api/oauth/callback`);
    expect(login.headers["set-cookie"]).toBeUndefined();
    expectNoCallbackWork();
    const result = await get(callbackPath(loginUrl.searchParams.get("state")!), proxyHeaders);
    expectRedirect(result, "/");
    expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith(fakeCode, `${publicOrigin}/api/oauth/callback`);
    expectCookie(result);
  });

  it("state con URL absoluta conserva sólo pathname, no el origen externo", async () => {
    const result = await get(callbackPath(encodedState("https://external.example.invalid/dashboard?tab=old#fragment")), proxyHeaders);
    expectRedirect(result, "/dashboard");
    expect(new URL(result.headers.location!, publicOrigin).origin).toBe(publicOrigin);
    expectCookie(result);
  });
});
