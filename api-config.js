/*
 * Public frontend API configuration.
 *
 * Vercel deployments proxy /api through the same site so mobile browsers can
 * keep the HttpOnly session cookie as a first-party cookie. Local development
 * keeps using the existing localhost API selection in db.js.
 * This file must never contain API keys or other secrets.
 */
const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
const isVercelDeployment = location.hostname.toLowerCase().endsWith(".vercel.app");

globalThis.FORMFIT_API_BASE_URL = !localHosts.has(location.hostname.toLowerCase()) && isVercelDeployment
    ? "/api"
    : "";
