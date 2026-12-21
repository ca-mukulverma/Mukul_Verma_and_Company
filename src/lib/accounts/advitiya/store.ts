// Advitiya Imaging Desk's data in Cloudflare R2 (docs/ACCOUNTS.md section 6), same layout as the other desks:
//   accounts/advitiya/desk.db.gz            the desk's SQLite database (gzipped), saved with its ETag
//   accounts/advitiya/backups/YYYYMMDD.db.gz one copy a day, kept 60 days
//   accounts/advitiya/files/<path>          day sheets, vouchers, statements, reports … (AIM/…)
export { MAX_BODY, contentType, safePath } from "@/lib/accounts/gudakesa/store";

export const ADV_PREFIX = "accounts/advitiya/";
export const ADV_DB = `${ADV_PREFIX}desk.db.gz`;
export const ADV_BACKUPS = `${ADV_PREFIX}backups/`;
export const ADV_FILES = `${ADV_PREFIX}files/`;
