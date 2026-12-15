import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { gunzipSync } from "zlib";

// Compliance documents are kept in Cloudflare R2 (see docs/COMPLIANCE.md for
// the one-time setup). Browsers upload and download directly with short-lived
// signed links, so files never pass through Vercel's 4.5 MB request limit.

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const bucket = process.env.R2_BUCKET;

export function r2Configured() {
  return !!(accountId && accessKeyId && secretAccessKey && bucket);
}

let client: S3Client | null = null;
function r2() {
  if (!r2Configured()) throw new Error("Document storage (Cloudflare R2) is not set up yet");
  client ??= new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    // Without this the SDK puts the checksum of an empty body into signed
    // upload links, so the browser's real file fails the check
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return client;
}

// A link the browser PUTs the file to, valid for 10 minutes. The browser must
// send the same Content-Type (and Content-Encoding for gzipped files).
export async function uploadUrl(key: string, contentType: string, gzipped: boolean) {
  return getSignedUrl(
    r2(),
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ...(gzipped && { ContentEncoding: "gzip" }) }),
    { expiresIn: 600 }
  );
}

// A download link; R2 sends gzipped files with Content-Encoding: gzip, so the
// browser saves them unpacked
export async function downloadUrl(key: string, fileName: string, expiresIn = 300) {
  return getSignedUrl(
    r2(),
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${fileName.replace(/["\\\r\n]/g, "")}"`,
    }),
    { expiresIn }
  );
}

// Size of a stored object, or null if it isn't there
export async function objectSize(key: string): Promise<number | null> {
  try {
    const head = await r2().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return head.ContentLength ?? null;
  } catch {
    return null;
  }
}

// The stored bytes (still gzipped for gzipped files)
export async function readObject(key: string): Promise<Buffer> {
  const result = await r2().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = await result.Body!.transformToByteArray();
  return Buffer.from(bytes);
}

export async function deleteObject(key: string) {
  await r2().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

// Deletes every object whose key starts with the prefix; returns how many
export async function deletePrefix(prefix: string): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await r2().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
    if (keys.length) {
      await r2().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
      deleted += keys.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

// A plain GET link (no response headers changed), e.g. for the Audit Agent to read its "check now" file
export async function getUrl(key: string, expiresIn: number) {
  return getSignedUrl(r2(), new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });
}

// Stores bytes the server received itself (small files only, e.g. a client
// PC's support zip, which comes through the API with the client's key)
export async function putObject(key: string, body: Buffer, contentType: string) {
  await r2().send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
}

// Deletes the objects under the prefix stored before `before`; returns how many
export async function deleteOlderThan(prefix: string, before: Date): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await r2().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key && o.LastModified && o.LastModified < before ? [{ Key: o.Key }] : []));
    if (keys.length) {
      await r2().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
      deleted += keys.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

// ─── JSON documents with safe concurrent writes (SG Desk, docs/SG_DESK.md) ──

export class R2Conflict extends Error {}

// The document and its ETag, or null when it isn't there
export async function readJson<T>(key: string): Promise<{ data: T; etag: string } | null> {
  try {
    const result = await r2().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    let bytes: Buffer = Buffer.from(await result.Body!.transformToByteArray());
    // Uploaded by a browser gzipped (Content-Encoding: gzip)
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
    return { data: JSON.parse(bytes.toString("utf-8")) as T, etag: result.ETag ?? "" };
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

// Writes only if the stored document is still the one read (etag), or is not
// there yet (etag null); else R2Conflict. Returns the new ETag.
export async function writeJson(key: string, data: unknown, etag: string | null | undefined): Promise<string> {
  try {
    const result = await r2().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: JSON.stringify(data),
        ContentType: "application/json",
        ...(etag === null ? { IfNoneMatch: "*" } : etag ? { IfMatch: etag } : {}),
      })
    );
    return result.ETag ?? "";
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.$metadata?.httpStatusCode === 412 || e?.name === "PreconditionFailed" || e?.$metadata?.httpStatusCode === 409) throw new R2Conflict("Changed by someone else meanwhile");
    throw error;
  }
}

// A link to read an object in the browser (fetch, an <iframe> for a PDF)
export async function viewUrl(key: string, contentType?: string, expiresIn = 900) {
  return getSignedUrl(r2(), new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentDisposition: "inline", ...(contentType && { ResponseContentType: contentType }) }), { expiresIn });
}

// ─── Whole files with an ETag (Gudakesa Desk's database, docs/ACCOUNTS.md) ──

// The object and its ETag; status 304 when it is still `ifNoneMatch`, 404 when not there
export async function readObjectIf(key: string, ifNoneMatch?: string | null): Promise<{ status: 200 | 304 | 404; body?: Buffer; etag?: string }> {
  try {
    const result = await r2().send(new GetObjectCommand({ Bucket: bucket, Key: key, ...(ifNoneMatch ? { IfNoneMatch: ifNoneMatch } : {}) }));
    return { status: 200, body: Buffer.from(await result.Body!.transformToByteArray()), etag: result.ETag ?? "" };
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.$metadata?.httpStatusCode === 304 || e?.name === "NotModified") return { status: 304, etag: ifNoneMatch ?? undefined };
    if (e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404) return { status: 404 };
    throw error;
  }
}

// Writes only if the stored object is still `etag` (null: only if not there yet); else R2Conflict
export async function putObjectIf(key: string, body: Buffer, contentType: string, etag: string | null): Promise<string> {
  try {
    const result = await r2().send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, ...(etag === null ? { IfNoneMatch: "*" } : { IfMatch: etag }) })
    );
    return result.ETag ?? "";
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.$metadata?.httpStatusCode === 412 || e?.name === "PreconditionFailed" || e?.$metadata?.httpStatusCode === 409) throw new R2Conflict("Changed by someone else meanwhile");
    throw error;
  }
}

// Keys (with size and time) under a prefix
export async function listObjects(prefix: string): Promise<{ key: string; size: number; at: string }[]> {
  const out: { key: string; size: number; at: string }[] = [];
  let token: string | undefined;
  do {
    const page = await r2().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of page.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: o.Size ?? 0, at: o.LastModified?.toISOString() ?? "" });
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return out;
}
