import { beforeEach, describe, expect, it } from "bun:test";
import { createApi } from "../lib/api.mjs";

const BASE = "https://clipkaro.test";
const ADMIN = "owner@example.com";

class MemoryStore {
  constructor() {
    this.data = new Map();
  }
  async get(collection, key) {
    return this.data.get(collection)?.get(key) ?? null;
  }
  async set(collection, key, value) {
    if (!this.data.has(collection)) this.data.set(collection, new Map());
    this.data.get(collection).set(key, structuredClone(value));
  }
  async list(collection) {
    return [...(this.data.get(collection) || new Map())].map(([key, value]) => ({
      key,
      value: structuredClone(value),
    }));
  }
}

function makeApi(env = {}) {
  return createApi({
    store: new MemoryStore(),
    env: {
      SESSION_SECRET: "test-secret-for-clipkaro",
      ADMIN_EMAIL: ADMIN,
      ...env,
    },
  });
}

async function call(api, path, { method = "GET", body, cookie, origin = BASE } = {}) {
  const headers = { "x-forwarded-host": "clipkaro.test" };
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await api(
    new Request(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  const setCookie = response.headers.get("set-cookie") || "";
  return {
    status: response.status,
    data,
    cookie: setCookie ? setCookie.split(";")[0] : "",
    setCookie,
  };
}

async function signup(api, email, password = "password123", name = "Test User") {
  return call(api, "/api/auth/signup", {
    method: "POST",
    body: { name, email, password },
  });
}

describe("ClipKaro API", () => {
  let api;

  beforeEach(() => {
    api = makeApi();
  });

  it("signs up an admin, sets a session cookie and returns the user", async () => {
    const created = await signup(api, ADMIN, "password123", "Owner");
    expect(created.status).toBe(201);
    expect(created.data.user.email).toBe(ADMIN);
    expect(created.data.user.isAdmin).toBe(true);
    expect(created.data.user.access).toBe(true);
    expect(created.setCookie).toContain("HttpOnly");
    expect(created.setCookie).toContain("SameSite=Lax");
    expect(created.setCookie).toContain("Secure");

    const me = await call(api, "/api/me", { cookie: created.cookie });
    expect(me.status).toBe(200);
    expect(me.data.user.name).toBe("Owner");
  });

  it("rejects duplicate accounts, bad passwords and missing sessions", async () => {
    const created = await signup(api, "creator@example.com");
    expect(created.status).toBe(201);

    const duplicate = await signup(api, "creator@example.com");
    expect(duplicate.status).toBe(409);

    const wrong = await call(api, "/api/auth/login", {
      method: "POST",
      body: { email: "creator@example.com", password: "wrong-password" },
    });
    expect(wrong.status).toBe(401);

    const good = await call(api, "/api/auth/login", {
      method: "POST",
      body: { email: "creator@example.com", password: "password123" },
    });
    expect(good.status).toBe(200);
    expect(good.data.user.email).toBe("creator@example.com");

    const anonymous = await call(api, "/api/me");
    expect(anonymous.status).toBe(401);
    expect(anonymous.data.user).toBeNull();

    const admin = await call(api, "/api/admin/overview");
    expect(admin.status).toBe(401);
  });

  it("refuses to boot in production without a session secret", () => {
    expect(() =>
      createApi({ store: new MemoryStore(), env: {}, requireSecret: true }),
    ).toThrow("SESSION_SECRET");
  });

  it("rejects cross-origin writes", async () => {
    const response = await call(api, "/api/auth/signup", {
      method: "POST",
      origin: "https://evil.example",
      body: { email: "creator@example.com", password: "password123" },
    });
    expect(response.status).toBe(403);
  });
});

describe("ClipKaro plans", () => {
  it("keeps the studio free while the paywall is off", async () => {
    const api = makeApi({ PAYWALL: "false" });
    const created = await signup(api, "free@example.com");
    expect(created.data.user.paywall).toBe(false);
    expect(created.data.user.access).toBe(true);
    expect(created.data.user.priceInr).toBe(100);
  });

  it("locks new users behind the paywall and unlocks one-time codes", async () => {
    const api = makeApi({ PAYWALL: "true", PRICE_INR: "100" });
    const admin = await signup(api, ADMIN, "password123", "Owner");

    const generated = await call(api, "/api/admin/codes", {
      method: "POST",
      cookie: admin.cookie,
      body: { days: 7, count: 1 },
    });
    expect(generated.status).toBe(201);
    const code = generated.data.codes[0].code;
    expect(code).toMatch(/^CK-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const created = await signup(api, "paid@example.com");
    expect(created.data.user.paywall).toBe(true);
    expect(created.data.user.access).toBe(false);
    expect(created.data.user.planExpiresAt).toBe(0);

    const redeemed = await call(api, "/api/redeem", {
      method: "POST",
      cookie: created.cookie,
      body: { code },
    });
    expect(redeemed.status).toBe(200);
    expect(redeemed.data.daysAdded).toBe(7);
    expect(redeemed.data.user.access).toBe(true);
    expect(redeemed.data.user.planExpiresAt).toBeGreaterThan(Date.now());

    const again = await call(api, "/api/redeem", {
      method: "POST",
      cookie: created.cookie,
      body: { code },
    });
    expect(again.status).toBe(409);
  });

  it("lets an admin grant days by email and shows totals in the overview", async () => {
    const api = makeApi({ PAYWALL: "true" });
    const admin = await signup(api, ADMIN, "password123", "Owner");
    const creator = await signup(api, "creator@example.com");

    const granted = await call(api, "/api/admin/grant", {
      method: "POST",
      cookie: admin.cookie,
      body: { email: "creator@example.com", days: 7 },
    });
    expect(granted.status).toBe(200);
    expect(granted.data.user.planExpiresAt).toBeGreaterThan(Date.now());

    const overview = await call(api, "/api/admin/overview", {
      cookie: admin.cookie,
    });
    expect(overview.status).toBe(200);
    expect(overview.data.totalUsers).toBe(2);
    expect(overview.data.activePlans).toBe(1);
    expect(overview.data.users.map((user) => user.email)).toContain(
      "creator@example.com",
    );

    const forbidden = await call(api, "/api/admin/overview", {
      cookie: creator.cookie,
    });
    expect(forbidden.status).toBe(403);
  });

  it("grants a signup trial when TRIAL_DAYS is configured", async () => {
    const api = makeApi({ PAYWALL: "true", TRIAL_DAYS: "7" });
    const created = await signup(api, "trial@example.com");
    expect(created.data.user.access).toBe(true);
    expect(created.data.user.planExpiresAt).toBeGreaterThan(
      Date.now() + 6 * 24 * 60 * 60 * 1000,
    );
  });
});
