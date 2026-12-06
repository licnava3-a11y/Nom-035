/**
 * Configuración de rate limiting para protección contra ataques DoS y spam.
 * Los límites compartidos de API permiten la navegación normal del dashboard.
 */

import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request, Response } from "express";
import { logStructured } from "./logger";

/** Clave por IP con el manejo oficial de subredes IPv6; no depende de tokens del cliente. */
const generateKey = (req: Request): string => ipKeyGenerator(req.ip ?? "");

const isDevelopment = () => process.env.NODE_ENV === "development";

/**
 * El montaje global también precede a los assets y al health check.
 * Excluirlos evita que cargar la aplicación agote el presupuesto de la API
 * y mantiene salud disponible incluso si una IP ha alcanzado su límite.
 */
const skipGlobalRequest = (req: Request): boolean => {
  if (isDevelopment()) return true;
  const path = req.originalUrl.split("?")[0].toLowerCase();
  const isApi = path === "/api" || path.startsWith("/api/");
  const isHealth = path === "/api/health" || path === "/api/health/";
  return !isApi || isHealth;
};

/** Usar el mismo tiempo restante que Retry-After, no una espera fija que ya haya transcurrido. */
const sendRateLimitResponse = (res: Response, error: string, windowSeconds: number) => {
  const headerSeconds = Number(res.getHeader("Retry-After"));
  const retryAfter = Number.isFinite(headerSeconds) && headerSeconds > 0
    ? Math.ceil(headerSeconds)
    : windowSeconds;
  res.status(429).json({ error, retryAfter });
};

/**
 * Límite global: 300 solicitudes por minuto por IP, solamente rutas /api.
 * Assets, navegación HTML y /api/health no consumen este contador.
 * Desactivado exclusivamente en desarrollo.
 */
export const globalLimiter = rateLimit({
  skip: skipGlobalRequest,
  windowMs: 60 * 1000,
  max: 300,
  message: {
    error: "Demasiadas solicitudes desde esta IP, por favor intenta nuevamente en 1 minuto.",
    retryAfter: 60,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: generateKey,
  handler: (_req: Request, res: Response) => {
    sendRateLimitResponse(res, "Demasiadas solicitudes desde esta IP, por favor intenta nuevamente en 1 minuto.", 60);
  },
});

/**
 * Autenticación: 30 intentos fallidos por 15 minutos por IP.
 * Las respuestas exitosas (incluidos redirects OAuth) se descuentan.
 * Desactivado exclusivamente en desarrollo, nunca en producción.
 */
export const authLimiter = rateLimit({
  skip: isDevelopment,
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: {
    error: "Demasiados intentos de autenticación desde esta IP, por favor intenta nuevamente en 15 minutos.",
    retryAfter: 900,
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: generateKey,
  handler: (_req: Request, res: Response) => {
    logStructured("warn", "rate_limit_exceeded", { scope: "auth" });
    sendRateLimitResponse(res, "Demasiados intentos de autenticación. Por favor intenta nuevamente en 15 minutos.", 900);
  },
});

/** Contacto: 3 envíos por hora por IP; protección estricta contra spam intacta. */
export const contactFormLimiter = rateLimit({
  skip: isDevelopment,
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: {
    error: "Has enviado demasiados mensajes. Por favor intenta nuevamente en 1 hora.",
    retryAfter: 3600,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: generateKey,
  handler: (_req: Request, res: Response) => {
    logStructured("warn", "rate_limit_exceeded", { scope: "contact_form" });
    sendRateLimitResponse(res, "Has enviado demasiados mensajes. Por favor intenta nuevamente en 1 hora.", 3600);
  },
});

/**
 * API/tRPC: 120 solicitudes por minuto por IP.
 * auth.me permanece protegido y comparte este presupuesto con el dashboard.
 * Desactivado exclusivamente en desarrollo.
 */
export const apiLimiter = rateLimit({
  skip: isDevelopment,
  windowMs: 60 * 1000,
  max: 120,
  message: {
    error: "Demasiadas solicitudes a la API. Por favor intenta nuevamente en 1 minuto.",
    retryAfter: 60,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: generateKey,
  handler: (req: Request, res: Response) => {
    logStructured("warn", "rate_limit_exceeded", { scope: "api", path: req.path });
    sendRateLimitResponse(res, "Demasiadas solicitudes a la API. Por favor intenta nuevamente en 1 minuto.", 60);
  },
});

/** Exportaciones: 10 solicitudes por 10 minutos por IP; protección estricta intacta. */
export const exportLimiter = rateLimit({
  skip: isDevelopment,
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: {
    error: "Demasiadas exportaciones solicitadas. Por favor intenta nuevamente en 10 minutos.",
    retryAfter: 600,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: generateKey,
  handler: (_req: Request, res: Response) => {
    logStructured("warn", "rate_limit_exceeded", { scope: "export" });
    sendRateLimitResponse(res, "Demasiadas exportaciones solicitadas. Por favor intenta nuevamente en 10 minutos.", 600);
  },
});
