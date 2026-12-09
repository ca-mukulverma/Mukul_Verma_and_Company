// Gudakesa Desk's data in Cloudflare R2 (docs/ACCOUNTS.md):
//   accounts/gudakesa/gudakesa.db.gz        the desk's SQLite database (gzipped), saved with its ETag
//   accounts/gudakesa/backups/YYYYMMDD.db.gz one copy a day, kept 60 days
//   accounts/gudakesa/files/<path>          PDFs, reports, payslips, statements … (paths as on the PC's data folder)
export const GK_PREFIX = "accounts/gudakesa/";
export const GK_DB = `${GK_PREFIX}gudakesa.db.gz`;
export const GK_BACKUPS = `${GK_PREFIX}backups/`;
export const GK_FILES = `${GK_PREFIX}files/`;
export const MAX_BODY = 4 * 1024 * 1024; // Vercel takes 4.5 MB in one request

// A data-folder path the desk may use: relative, no "..", no odd characters
export function safePath(p: string | null): string | null {
  if (!p) return null;
  const s = p.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!s || s.length > 400 || s.split("/").some((part) => part === ".." || part === "." || part === "")) return null;
  if (/[\u0000-\u001f]/.test(s)) return null;
  return s;
}

export function contentType(p: string) {
  const ext = p.toLowerCase().split(".").pop() ?? "";
  return (
    {
      pdf: "application/pdf",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      xls: "application/vnd.ms-excel",
      csv: "text/csv",
      txt: "text/plain; charset=utf-8",
      json: "application/json",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      zip: "application/zip",
      xml: "text/xml",
    } as Record<string, string>
  )[ext] ?? "application/octet-stream";
}
