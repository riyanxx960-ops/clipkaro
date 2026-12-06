import { join, normalize } from "node:path";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { createApi } from "./lib/api.mjs";

const ROOT = import.meta.dir;
const PUBLIC = join(ROOT, "public");
const DATA_DIR = join(ROOT, ".data");
const DATA_FILE = join(DATA_DIR, "store.json");
const PORT = Number(process.env.PORT) || 8787;

class FileStore {
  constructor() {
    this.data = { users: {}, codes: {} };
    this.ready = this.load();
    this.writing = Promise.resolve();
  }

  async load() {
    try {
      const raw = await readFile(DATA_FILE, "utf8");
      const parsed = JSON.parse(raw);
      this.data = {
        users: parsed.users || {},
        codes: parsed.codes || {},
      };
    } catch {
      // First run: empty store.
    }
  }

  async get(collection, key) {
    await this.ready;
    return this.data[collection]?.[key] ?? null;
  }

  async set(collection, key, value) {
    await this.ready;
    this.data[collection] ||= {};
    this.data[collection][key] = value;
    await this.persist();
  }

  async list(collection) {
    await this.ready;
    return Object.entries(this.data[collection] || {}).map(([key, value]) => ({
      key,
      value,
    }));
  }

  persist() {
    this.writing = this.writing.then(async () => {
      await mkdir(DATA_DIR, { recursive: true });
      const temp = `${DATA_FILE}.tmp`;
      await writeFile(temp, JSON.stringify(this.data, null, 2));
      await rename(temp, DATA_FILE);
    });
    return this.writing;
  }
}

const store = new FileStore();
const api = createApi({
  store,
  env: {
    ...process.env,
    SESSION_SECRET: process.env.SESSION_SECRET || "local-dev-secret-do-not-use-live",
    ADMIN_EMAIL: process.env.ADMIN_EMAIL || "admin@clipkaro.local",
  },
});

function safePath(pathname) {
  let path = pathname === "/" ? "/index.html" : pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (path.includes("\0")) return null;
  const full = normalize(join(PUBLIC, path));
  if (!full.startsWith(PUBLIC)) return null;
  return full;
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return api(req);
    }

    const filePath = safePath(url.pathname);
    if (filePath) {
      const file = Bun.file(filePath);
      if (await file.exists()) {
        const headers = new Headers();
        headers.set("x-content-type-options", "nosniff");
        headers.set("x-frame-options", "DENY");
        headers.set("referrer-policy", "strict-origin-when-cross-origin");
        headers.set(
          "content-security-policy",
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; connect-src * blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        );
        if (url.pathname.startsWith("/vendor/")) {
          headers.set("cache-control", "public, max-age=31536000, immutable");
        } else {
          headers.set("cache-control", "no-cache");
        }
        return new Response(file, { headers });
      }
    }

    return new Response(Bun.file(join(PUBLIC, "index.html")), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "content-security-policy":
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; connect-src * blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      },
    });
  },
});

console.log(`ClipKaro dev server → http://localhost:${server.port}`);
console.log(`Admin email → ${process.env.ADMIN_EMAIL || "admin@clipkaro.local"}`);
