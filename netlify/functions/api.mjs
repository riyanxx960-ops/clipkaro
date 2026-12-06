import { getStore } from "@netlify/blobs";
import { createApi } from "../../lib/api.mjs";

const stores = new Map();

function storeFor(name) {
  if (!stores.has(name)) {
    stores.set(
      name,
      getStore({
        name,
        consistency: "strong",
      }),
    );
  }
  return stores.get(name);
}

const store = {
  async get(collection, key) {
    try {
      return await storeFor(collection).get(key, { type: "json" });
    } catch (error) {
      if (error?.status === 404) return null;
      throw error;
    }
  },
  async set(collection, key, value) {
    await storeFor(collection).setJSON(key, value);
  },
  async list(collection) {
    const result = await storeFor(collection).list();
    const blobs = result?.blobs || [];
    const rows = await Promise.all(
      blobs.map(async (blob) => ({
        key: blob.key,
        value: await storeFor(collection).get(blob.key, { type: "json" }),
      })),
    );
    return rows.filter((row) => row.value !== null && row.value !== undefined);
  },
};

const api = createApi({ store, env: process.env, requireSecret: true });

export default async function handler(request) {
  return api(request);
}

export const config = {
  path: "/api/*",
};
