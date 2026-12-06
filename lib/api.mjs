import {
  createHmac,
  randomBytes,
  randomInt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const DAY = 24 * 60 * 60 * 1000;
const COOKIE_NAME = "ck_session";
const SESSION_DAYS = 7;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_TTL_DAYS = 90;
const MAX_BODY = 100_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, cookies = []) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(data), { status, headers });
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function cleanName(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 60);
}

function isEmail(value) {
  return (
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)
  );
}

function userKey(email) {
  return `u_${base64url(email)}`;
}

function addDays(timestamp, days) {
  const base = Math.max(Date.now(), Number(timestamp) || 0);
  return base + days * DAY;
}

function makeCode() {
  const group = () =>
    Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  return `CK-${group()}-${group()}`;
}

async function readJson(req) {
  const length = Number(req.headers.get("content-length") || 0);
  if (length > MAX_BODY) throw new HttpError(413, "Request is too large.");
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "Request is too large.");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid JSON body.");
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function sameOrigin(req) {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host =
    req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function clientIp(req) {
  return (
    req.headers.get("x-nf-client-connection-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "local"
  );
}

function publicUser(user, adminEmail, paywall, priceInr) {
  const planExpiresAt = Number(user.planExpiresAt) || 0;
  const isAdmin = !!adminEmail && user.email === adminEmail;
  const access = !paywall || isAdmin || planExpiresAt > Date.now();
  return {
    email: user.email,
    name: user.name || "",
    planExpiresAt,
    isAdmin,
    access,
    paywall,
    priceInr,
  };
}

export function createApi({ store, env = {}, requireSecret = false }) {
  if (requireSecret && !env.SESSION_SECRET) {
    throw new Error(
      "SESSION_SECRET is not set. Add it in Netlify site environment variables before deploying.",
    );
  }
  const paywall =
    String(env.PAYWALL || "").toLowerCase() === "true" ||
    String(env.PAYWALL || "") === "1";
  const priceInr = Math.max(1, Number(env.PRICE_INR) || 100);
  const trialDays = Math.max(0, Math.min(30, Number(env.TRIAL_DAYS) || 0));
  const adminEmail = normalizeEmail(env.ADMIN_EMAIL);
  const sessionSecret = String(env.SESSION_SECRET || "clipkaro-local-dev-secret");
  const paymentUrl = String(env.RAZORPAY_PAYMENT_URL || "").trim();
  const supportEmail = String(env.SUPPORT_EMAIL || "").trim();

  if (!env.SESSION_SECRET) {
    console.warn(
      "[clipkaro] SESSION_SECRET is not set. Using an insecure development secret.",
    );
  }

  function signSession(email) {
    const payload = base64url(
      JSON.stringify({ sub: email, exp: Date.now() + SESSION_DAYS * DAY }),
    );
    const signature = createHmac("sha256", sessionSecret)
      .update(payload)
      .digest("base64url");
    return `${payload}.${signature}`;
  }

  function readSession(req) {
    const token = parseCookies(req.headers.get("cookie"))[COOKIE_NAME];
    if (!token) return null;
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return null;
    const expected = createHmac("sha256", sessionSecret)
      .update(payload)
      .digest("base64url");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (!data.sub || !Number.isFinite(data.exp) || data.exp < Date.now()) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  }

  function cookieFor(value, req, maxAge = SESSION_DAYS * 24 * 60 * 60) {
    const proto =
      req.headers.get("x-forwarded-proto") || new URL(req.url).protocol.replace(":", "");
    const secure = proto.split(",")[0].trim() === "https";
    return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  }

  async function currentUser(req) {
    const session = readSession(req);
    if (!session) return null;
    return store.get("users", userKey(session.sub));
  }

  async function requireUser(req) {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, "Please log in to continue.");
    return user;
  }

  async function requireAdmin(req) {
    const user = await requireUser(req);
    if (!adminEmail || user.email !== adminEmail) {
      throw new HttpError(403, "Admin access only.");
    }
    return user;
  }

  async function saveUser(user) {
    await store.set("users", userKey(user.email), user);
  }

  function ensureSameOrigin(req) {
    if (!sameOrigin(req)) {
      throw new HttpError(403, "Request origin did not match this site.");
    }
  }

  // Deliberately small in-memory limiter. It is a speed bump, not a wall.
  const attempts = new Map();
  function checkLoginLimit(key) {
    const now = Date.now();
    if (attempts.size > 5000) attempts.clear();
    const entry = attempts.get(key);
    if (!entry || entry.reset < now) {
      attempts.set(key, { count: 0, reset: now + 10 * 60 * 1000 });
      return;
    }
    if (entry.count >= 10) {
      throw new HttpError(429, "Too many attempts. Try again in 10 minutes.");
    }
  }
  function noteLoginFailure(key) {
    const entry = attempts.get(key) || { count: 0, reset: Date.now() + 600000 };
    entry.count += 1;
    attempts.set(key, entry);
  }

  async function handle(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method.toUpperCase();

    if (method === "GET" && path === "/api/config") {
      return json({
        paywall,
        priceInr,
        trialDays,
        paymentUrl,
        supportEmail,
        sessionDays: SESSION_DAYS,
      });
    }

    if (method === "POST" && path === "/api/auth/signup") {
      ensureSameOrigin(req);
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const name = cleanName(body.name);
      const password = String(body.password || "");

      if (!isEmail(email)) throw new HttpError(400, "Enter a valid email address.");
      if (password.length < 8) {
        throw new HttpError(400, "Password must be at least 8 characters.");
      }
      if (password.length > 200) {
        throw new HttpError(400, "Password is too long.");
      }

      const existing = await store.get("users", userKey(email));
      if (existing) throw new HttpError(409, "An account with this email already exists.");

      const salt = randomBytes(16).toString("hex");
      const passHash = scryptSync(password, salt, 64).toString("hex");
      const now = Date.now();
      const user = {
        email,
        name,
        salt,
        passHash,
        createdAt: now,
        planExpiresAt: trialDays > 0 ? now + trialDays * DAY : 0,
      };
      await saveUser(user);

      const view = publicUser(user, adminEmail, paywall, priceInr);
      return json({ user: view }, 201, [cookieFor(signSession(email), req)]);
    }

    if (method === "POST" && path === "/api/auth/login") {
      ensureSameOrigin(req);
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const limitKey = `${clientIp(req)}:${email}`;
      checkLoginLimit(limitKey);

      if (!isEmail(email) || !password) {
        throw new HttpError(400, "Enter your email and password.");
      }

      const user = await store.get("users", userKey(email));
      const salt = user ? user.salt : "00000000000000000000000000000000";
      const expected = user ? Buffer.from(user.passHash, "hex") : Buffer.alloc(64);
      const actual = scryptSync(password, salt, 64);

      if (!user || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        noteLoginFailure(limitKey);
        throw new HttpError(401, "Email or password is incorrect.");
      }

      attempts.delete(limitKey);
      const view = publicUser(user, adminEmail, paywall, priceInr);
      return json({ user: view }, 200, [cookieFor(signSession(email), req)]);
    }

    if (method === "POST" && path === "/api/auth/logout") {
      ensureSameOrigin(req);
      return json({ ok: true }, 200, [cookieFor("", req, 0)]);
    }

    if (method === "GET" && path === "/api/me") {
      const user = await currentUser(req);
      if (!user) return json({ user: null }, 401);
      return json({ user: publicUser(user, adminEmail, paywall, priceInr) });
    }

    if (method === "POST" && path === "/api/redeem") {
      ensureSameOrigin(req);
      const user = await requireUser(req);
      const body = await readJson(req);
      const code = String(body.code || "").trim().toUpperCase();
      if (!/^CK-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code)) {
        throw new HttpError(400, "That access code doesn’t look right.");
      }
      const record = await store.get("codes", code);
      if (!record) throw new HttpError(404, "Access code not found.");
      if (record.usedBy) throw new HttpError(409, "This code has already been used.");
      if (record.expiresAt && record.expiresAt < Date.now()) {
        throw new HttpError(410, "This access code has expired.");
      }

      const days = Math.max(1, Math.min(365, Number(record.days) || 7));
      await store.set("codes", code, {
        ...record,
        usedBy: user.email,
        usedAt: Date.now(),
      });
      user.planExpiresAt = addDays(user.planExpiresAt, days);
      await saveUser(user);

      return json({
        user: publicUser(user, adminEmail, paywall, priceInr),
        daysAdded: days,
      });
    }

    if (method === "GET" && path === "/api/admin/overview") {
      await requireAdmin(req);
      const [users, codes] = await Promise.all([
        store.list("users"),
        store.list("codes"),
      ]);
      const now = Date.now();
      const rows = users
        .map(({ value }) => value)
        .filter(Boolean)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 100)
        .map((u) => ({
          email: u.email,
          name: u.name || "",
          createdAt: u.createdAt || 0,
          planExpiresAt: u.planExpiresAt || 0,
          active: (u.planExpiresAt || 0) > now,
        }));
      return json({
        totalUsers: users.length,
        activePlans: users.filter(({ value }) => (value?.planExpiresAt || 0) > now)
          .length,
        unusedCodes: codes.filter(
          ({ value }) =>
            value && !value.usedBy && (!value.expiresAt || value.expiresAt > now),
        ).length,
        users: rows,
      });
    }

    if (method === "POST" && path === "/api/admin/codes") {
      const admin = await requireAdmin(req);
      ensureSameOrigin(req);
      const body = await readJson(req);
      const days = Math.round(Number(body.days));
      const count = Math.round(Number(body.count));
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        throw new HttpError(400, "Days must be between 1 and 365.");
      }
      if (!Number.isFinite(count) || count < 1 || count > 25) {
        throw new HttpError(400, "Generate between 1 and 25 codes at a time.");
      }

      const created = [];
      for (let i = 0; i < count; i += 1) {
        let code = makeCode();
        while (await store.get("codes", code)) code = makeCode();
        const record = {
          code,
          days,
          createdAt: Date.now(),
          createdBy: admin.email,
          expiresAt: Date.now() + CODE_TTL_DAYS * DAY,
          usedBy: null,
          usedAt: null,
        };
        await store.set("codes", code, record);
        created.push(record);
      }
      return json({ codes: created }, 201);
    }

    if (method === "POST" && path === "/api/admin/grant") {
      await requireAdmin(req);
      ensureSameOrigin(req);
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const days = Math.round(Number(body.days));
      if (!isEmail(email)) throw new HttpError(400, "Enter a valid email.");
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        throw new HttpError(400, "Days must be between 1 and 365.");
      }
      const user = await store.get("users", userKey(email));
      if (!user) throw new HttpError(404, "No account with that email.");
      user.planExpiresAt = addDays(user.planExpiresAt, days);
      await saveUser(user);
      return json({
        user: publicUser(user, adminEmail, paywall, priceInr),
        daysAdded: days,
      });
    }

    throw new HttpError(404, "API route not found.");
  }

  return async function requestHandler(req) {
    try {
      return await handle(req);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message }, error.status);
      }
      console.error("[clipkaro] Unhandled API error:", error);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  };
}
