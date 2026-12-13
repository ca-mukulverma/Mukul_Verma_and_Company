// Mangalnath & Clump Desk's data in Cloudflare R2 (docs/ACCOUNTS.md), same layout as Gudakesa Desk:
//   accounts/mc/desk.db.gz            the desk's SQLite database (gzipped), saved with its ETag
//   accounts/mc/backups/YYYYMMDD.db.gz one copy a day, kept 60 days
//   accounts/mc/files/<path>          statements, suspense lists, replies … (SMC/… and CNC/… per company)
export { MAX_BODY, contentType, safePath } from "@/lib/accounts/gudakesa/store";

export const MC_PREFIX = "accounts/mc/";
export const MC_DB = `${MC_PREFIX}desk.db.gz`;
export const MC_BACKUPS = `${MC_PREFIX}backups/`;
export const MC_FILES = `${MC_PREFIX}files/`;
