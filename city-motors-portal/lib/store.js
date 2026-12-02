// Key-value storage: Postgres (Neon) online, JSON files on a PC.
// Values are JSON, kept gzipped.
//   DATABASE_URL (or POSTGRES_URL) set  -> table cm_kv in that database
//   otherwise                           -> files in ./data (or CM_DATA_DIR)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const DB_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || "";
const pack = (value) => zlib.gzipSync(JSON.stringify(value)).toString("base64");
const unpack = (text) => JSON.parse(zlib.gunzipSync(Buffer.from(text, "base64")).toString("utf8"));

// ─── Files ──────────────────────────────────────────────────────────────────

function fileStore() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = process.env.CM_DATA_DIR || path.join(here, "..", "data");
  fs.mkdirSync(dir, { recursive: true });
  const file = (key) => path.join(dir, `${key.replace(/[^a-z0-9_.-]/gi, "_")}.json`);
  return {
    kind: "files",
    async getMany(keys) {
      const out = {};
      for (const k of keys) {
        try {
          out[k] = JSON.parse(fs.readFileSync(file(k), "utf8"));
        } catch {
          out[k] = undefined;
        }
      }
      return out;
    },
    async set(key, value) {
      const tmp = `${file(key)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value));
      fs.renameSync(tmp, file(key));
    },
  };
}

// ─── Postgres (Neon, over HTTPS) ────────────────────────────────────────────

// connect: () => a tagged-template sql function (Neon's, or a stand-in in tests)
export function postgresStore(connect) {
  let sqlPromise;
  const sql = () =>
    (sqlPromise ??= (async () => {
      const q = await connect();
      await q`create table if not exists cm_kv (key text primary key, value text not null, updated_at timestamptz not null default now())`;
      return q;
    })());
  // Values already read by this server instance, by their update time
  const cache = new Map(); // key -> { at, value }
  return {
    kind: "postgres",
    async getMany(keys) {
      const q = await sql();
      const stamps = await q`select key, updated_at::text as at from cm_kv where key = any(${keys})`;
      const stale = stamps.filter((r) => cache.get(r.key)?.at !== r.at).map((r) => r.key);
      if (stale.length) {
        const rows = await q`select key, value, updated_at::text as at from cm_kv where key = any(${stale})`;
        for (const r of rows) cache.set(r.key, { at: r.at, value: unpack(r.value) });
      }
      const present = new Set(stamps.map((r) => r.key));
      const out = {};
      for (const k of keys) out[k] = present.has(k) ? cache.get(k)?.value : undefined;
      return out;
    },
    async set(key, value) {
      const q = await sql();
      const rows = await q`insert into cm_kv (key, value, updated_at) values (${key}, ${pack(value)}, now())
        on conflict (key) do update set value = excluded.value, updated_at = now() returning updated_at::text as at`;
      cache.set(key, { at: rows[0].at, value });
    },
  };
}

const neonConnect = async () => (await import("@neondatabase/serverless")).neon(DB_URL);
export const store = DB_URL ? postgresStore(neonConnect) : fileStore();

export async function get(key, fallback) {
  const v = (await store.getMany([key]))[key];
  return v === undefined ? fallback : v;
}
export const set = (key, value) => store.set(key, value);
export const getMany = (keys) => store.getMany(keys);
