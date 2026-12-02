// Optional Redis (Upstash, over HTTPS), for the Tally PC's once-a-minute check
// for "Refresh now". It keeps those checks off the database, so the database
// sleeps between real use. Without it the Tally PC checks every 10 minutes.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
export const hasRedis = Boolean(URL_ && TOKEN);

async function cmd(...args) {
  const res = await fetch(URL_, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const data = await res.json();
  if (data.error) throw new Error(`Redis: ${data.error}`);
  return data.result;
}

export const rget = (key) => (hasRedis ? cmd("GET", key) : null);
export const rset = (key, value) => (hasRedis ? cmd("SET", key, value) : null);
export const rdel = (key) => (hasRedis ? cmd("DEL", key) : null);
