import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Portal passwords at rest (client Logins and GSTR-9 parties' GST logins,
// docs/GSTR9.md §5): AES-256-GCM with the key in CREDENTIALS_KEY (32 bytes,
// base64; make one with `openssl rand -base64 32`). A stored value looks like
// "enc:v1:<iv>:<tag>:<data>" (base64 parts). Values saved before encryption
// was set up are plain text and are read as they are, so turning it on needs
// no downtime; scripts/encrypt-credentials.mjs converts the old rows.
//
// Without the key nothing is encrypted (and keyMissing() says so, for a
// warning on screen): the app keeps working, as before. Losing the key loses
// every encrypted password, so keep it with the other server secrets.

const PREFIX = "enc:v1:";

function key(): Buffer | null {
  const raw = process.env.CREDENTIALS_KEY?.trim();
  if (!raw) return null;
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("CREDENTIALS_KEY must be 32 bytes, base64 (openssl rand -base64 32)");
  return k;
}

export const keyMissing = () => !process.env.CREDENTIALS_KEY?.trim();

export const isSealed = (value: string | null | undefined) => !!value && value.startsWith(PREFIX);

// For saving: encrypted when a key is set, else as given
export function seal(plain: string): string {
  const k = key();
  if (!k || isSealed(plain)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${PREFIX}${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${data.toString("base64")}`;
}

// For reading: plain text for an encrypted value, an old plain value as it is
export function unseal(stored: string): string;
export function unseal(stored: string | null | undefined): string | null;
export function unseal(stored: string | null | undefined): string | null {
  if (stored == null) return null;
  if (!isSealed(stored)) return stored;
  const k = key();
  if (!k) throw new Error("A saved password is encrypted but CREDENTIALS_KEY is not set on the server");
  const [iv, tag, data] = stored.slice(PREFIX.length).split(":");
  const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

// A row (or rows) read from the database with the password shown as text
export function unsealPassword<T extends { password: string }>(row: T): T {
  return { ...row, password: unseal(row.password) };
}
