/**
 * Cute Paws Home — server code (Cloudflare Pages). Cloudflare runs this file automatically because it is named _worker.js.
 *
 * The website is the plain HTML/CSS/JS in /public. This small file only does two things:
 *   1. Admin login (one password, set as the ADMIN_PASSWORD secret)
 *   2. Saves what the owner can edit — the WhatsApp number, the policy pages, and each puppy's
 *      photos and status — in Cloudflare KV (a simple key-value store, binding name SETTINGS).
 *      No database. Photos are stored in the same KV store and served from /photos/<id>.
 *
 *   GET  /api/settings          the saved WhatsApp number + policy text (read by js/site.js)
 *   GET  /api/admin/me          is the admin logged in?
 *   POST /api/admin/login       { username, password }
 *   POST /api/admin/logout
 *   GET  /api/admin/settings    current saved values (login required)
 *   POST /api/admin/settings    save values (login required)
 *   POST /api/admin/photo       upload one photo, body = the image file (login required)
 *   GET  /photos/<id>           a photo uploaded in the admin
 *   everything else             the website files in /public
 */

const SETTINGS_KEY = "settings";
const COOKIE = "cph_admin";
const SESSION_DAYS = 7;
const MAX_POLICY_CHARS = 30000;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024; // photos are resized in the browser first, so they're usually 100–300 KB
const MAX_PHOTOS_PER_PUPPY = 12;
const PHOTO_TYPES = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" };
const STATUSES = ["available", "reserved", "sold"];
const enc = new TextEncoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/api/settings" && request.method === "GET") {
        return json(await readSettings(env), 200, { "Cache-Control": "no-cache" });
      }
      if (path.startsWith("/api/admin/")) return await admin(request, env, url);
      if (path.startsWith("/photos/") && request.method === "GET") return await servePhoto(env, path.slice("/photos/".length));
      if (path.startsWith("/api/")) return json({ error: "Not found" }, 404);
      if (path === "/_worker.js") return new Response("Not found", { status: 404 });
      return env.ASSETS.fetch(request);
    } catch (err) {
      console.error(err);
      return json({ error: err.message || "Server error" }, 500);
    }
  },
};

/* ---------------- settings storage (KV) ---------------- */
async function readSettings(env) {
  if (!env.SETTINGS) return {};
  return (await env.SETTINGS.get(SETTINGS_KEY, "json")) || {};
}

function cleanSettings(input) {
  const out = {};
  const digits = String(input.whatsappNumber || "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) throw new UserError("Enter the full WhatsApp number with country code, digits only (8 to 15 digits). Example: 15307238510");
  out.whatsappNumber = digits;
  out.whatsappDisplay = String(input.whatsappDisplay || "").trim().slice(0, 40) || "+" + digits;
  out.legal = {};
  const legal = input.legal && typeof input.legal === "object" ? input.legal : {};
  for (const [slug, page] of Object.entries(legal)) {
    if (!/^[a-z0-9-]{1,60}$/.test(slug) || !page || typeof page !== "object") continue;
    const title = String(page.title || "").trim().slice(0, 100);
    const text = String(page.text || "").replace(/\r/g, "").slice(0, MAX_POLICY_CHARS);
    out.legal[slug] = { title, text };
  }
  // Which puppy list these puppy changes were made against (see data/content.json "catalog").
  out.puppiesCatalog = String(input.puppiesCatalog || "").slice(0, 40);
  out.puppies = {};
  const puppies = input.puppies && typeof input.puppies === "object" ? input.puppies : {};
  for (const [slug, p] of Object.entries(puppies)) {
    if (!/^[a-z0-9-]{1,80}$/.test(slug) || !p || typeof p !== "object") continue;
    const o = {};
    if (STATUSES.includes(p.status)) o.status = p.status;
    if (Array.isArray(p.images)) {
      o.images = p.images.map(String).filter((src) => /^\/photos\/[a-z0-9-]{8,64}$/.test(src) || /^\/images\/[\w./-]{1,120}$/.test(src)).slice(0, MAX_PHOTOS_PER_PUPPY);
    }
    out.puppies[slug] = o;
  }
  out.updatedAt = new Date().toISOString();
  return out;
}

/* ---------------- photos (stored in KV) ---------------- */
async function savePhoto(request, env) {
  const type = (request.headers.get("Content-Type") || "").split(";")[0].trim();
  if (!PHOTO_TYPES[type]) return json({ error: "Please upload a JPG, PNG or WebP photo." }, 415);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ error: "The photo was empty. Please try again." }, 400);
  if (bytes.byteLength > MAX_PHOTO_BYTES) return json({ error: "That photo is too large. Please try a smaller one." }, 413);
  const id = crypto.randomUUID();
  await env.SETTINGS.put(`photo:${id}`, bytes, { metadata: { type, uploadedAt: Date.now() } });
  return json({ url: `/photos/${id}` });
}

async function servePhoto(env, id) {
  if (!env.SETTINGS || !/^[a-z0-9-]{8,64}$/.test(id)) return new Response("Not found", { status: 404 });
  const { value, metadata } = await env.SETTINGS.getWithMetadata(`photo:${id}`, "arrayBuffer");
  if (!value) return new Response("Not found", { status: 404 });
  return new Response(value, {
    headers: { "Content-Type": (metadata && metadata.type) || "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" },
  });
}

/** Deletes photos that no puppy uses any more (skips ones uploaded in the last day, which may not be saved yet). */
async function removeUnusedPhotos(env, settings) {
  const used = new Set();
  for (const p of Object.values(settings.puppies || {})) for (const src of p.images || []) if (src.startsWith("/photos/")) used.add(src.slice(8));
  const dayAgo = Date.now() - 864e5;
  let cursor;
  do {
    const page = await env.SETTINGS.list({ prefix: "photo:", cursor });
    for (const k of page.keys) {
      const id = k.name.slice(6);
      const uploadedAt = (k.metadata && k.metadata.uploadedAt) || 0;
      if (!used.has(id) && uploadedAt < dayAgo) await env.SETTINGS.delete(k.name);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

/* ---------------- admin ---------------- */
async function admin(request, env, url) {
  const action = url.pathname.slice("/api/admin/".length);
  const method = request.method;
  const ip = request.headers.get("CF-Connecting-IP") || "local";

  // Block form posts coming from other websites
  if (method !== "GET") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return json({ error: "Forbidden" }, 403);
  }

  if (action === "me") {
    return json({ configured: Boolean(env.ADMIN_PASSWORD), storage: Boolean(env.SETTINGS), loggedIn: await isLoggedIn(request, env) });
  }

  if (action === "login" && method === "POST") {
    if (!env.ADMIN_PASSWORD) return json({ error: "The admin password isn't set yet. In Cloudflare, add a secret named ADMIN_PASSWORD (Worker → Settings → Variables and Secrets)." }, 400);
    if (tooManyAttempts(ip)) return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);
    const body = await request.json().catch(() => ({}));
    const userOk = await safeEqual(body.username || "", env.ADMIN_USERNAME || "admin");
    const passOk = await safeEqual(body.password || "", env.ADMIN_PASSWORD);
    if (userOk && passOk) {
      failures.delete(ip);
      return json({ ok: true }, 200, { "Set-Cookie": await sessionCookie(env, url) });
    }
    recordFailure(ip);
    await new Promise((r) => setTimeout(r, 600));
    return json({ error: "Wrong username or password." }, 401);
  }

  if (action === "logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure(url)}` });
  }

  if (!(await isLoggedIn(request, env))) return json({ error: "Please log in again.", loggedOut: true }, 401);

  if (action === "photo" && method === "POST") {
    if (!env.SETTINGS) return json({ error: "Storage isn't connected. Check the SETTINGS KV binding in wrangler.jsonc and redeploy." }, 500);
    return savePhoto(request, env);
  }

  if (action === "settings") {
    if (!env.SETTINGS) return json({ error: "Settings storage isn't connected. Check that wrangler.jsonc has the SETTINGS KV binding and redeploy." }, 500);
    if (method === "GET") return json({ settings: await readSettings(env) });
    if (method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") return json({ error: "Invalid request." }, 400);
      try {
        const clean = cleanSettings(body);
        await env.SETTINGS.put(SETTINGS_KEY, JSON.stringify(clean));
        await removeUnusedPhotos(env, clean).catch((e) => console.error("photo cleanup", e));
        return json({ ok: true, settings: clean });
      } catch (e) {
        if (e instanceof UserError) return json({ error: e.message }, 400);
        throw e;
      }
    }
  }

  return json({ error: "Not found." }, 404);
}

/* ---------------- login sessions (signed cookie, no storage needed) ---------------- */
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const secretOf = (env) => env.SESSION_SECRET || `cph-session::${env.ADMIN_PASSWORD}`;
const secure = (url) => (url.protocol === "https:" ? "; Secure" : "");

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

async function safeEqual(a, b) {
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(String(a))), crypto.subtle.digest("SHA-256", enc.encode(String(b)))]);
  const ax = new Uint8Array(x), ay = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ax.length; i++) diff |= ax[i] ^ ay[i];
  return diff === 0;
}

async function sessionCookie(env, url) {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  return `${COOKIE}=${exp}.${await hmac(secretOf(env), String(exp))}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure(url)}`;
}

async function isLoggedIn(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, sig] = m[1].split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, await hmac(secretOf(env), exp));
}

/* Brute-force protection: 10 failed logins per IP per 15 minutes */
const failures = new Map();
function tooManyAttempts(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60e3) { failures.delete(ip); return false; }
  return f.count >= 10;
}
function recordFailure(ip) {
  const f = failures.get(ip);
  if (!f || Date.now() - f.first > 15 * 60e3) failures.set(ip, { first: Date.now(), count: 1 });
  else f.count++;
}

/* ---------------- helpers ---------------- */
class UserError extends Error {}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...headers },
  });
}
