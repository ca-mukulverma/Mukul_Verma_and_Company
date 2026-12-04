// Encrypts the portal passwords saved before encryption was set up
// (docs/GSTR9.md §5, src/lib/secret-box.ts). Run once, after CREDENTIALS_KEY
// is set on the server, with the same key and the production database:
//
//   CREDENTIALS_KEY=<key> DATABASE_URL=<db> node scripts/encrypt-credentials.mjs
//
// Passwords already encrypted are left alone, so running it again is safe.
// Add --dry-run to only count what would change.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { PrismaClient } from "@prisma/client";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const { seal, isSealed, keyMissing, unseal } = await jiti.import(path.join(root, "src/lib/secret-box.ts"));

if (keyMissing()) {
  console.error("Set CREDENTIALS_KEY (the same key as the server) first.");
  process.exit(1);
}
const dryRun = process.argv.includes("--dry-run");
const prisma = new PrismaClient();

async function run(label, rows, update) {
  let done = 0;
  for (const row of rows) {
    if (!row.password || isSealed(row.password)) continue;
    const sealed = seal(row.password);
    // Read back before writing: the key must open what it made
    if (unseal(sealed) !== row.password) throw new Error(`Encryption check failed for ${label} ${row.id}`);
    if (!dryRun) await update(row.id, sealed);
    done++;
  }
  console.log(`${label}: ${done} of ${rows.length} ${dryRun ? "would be" : ""} encrypted`);
}

try {
  await run("Client logins", await prisma.credential.findMany({ select: { id: true, password: true } }), (id, password) =>
    prisma.credential.update({ where: { id }, data: { password } })
  );
  await run(
    "GSTR-9 parties",
    (await prisma.gstr9Party.findMany({ select: { id: true, gstPassword: true } })).map((p) => ({ id: p.id, password: p.gstPassword })),
    (id, password) => prisma.gstr9Party.update({ where: { id }, data: { gstPassword: password } })
  );
} finally {
  await prisma.$disconnect();
}
