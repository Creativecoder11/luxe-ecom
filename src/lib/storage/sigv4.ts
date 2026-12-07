import { createHash, createHmac } from "node:crypto";

/** AWS Signature Version 4 for S3-compatible storage (header authentication). Pure, so it is unit-testable. */

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding of one path segment (encodeURIComponent leaves !'()* alone). */
export function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface SignInput {
  method: "GET" | "PUT" | "DELETE";
  /** Already percent-encoded absolute path, e.g. "/bucket/products/ab/key.webp". */
  path: string;
  host: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  body: Uint8Array | null;
  /** Extra headers to sign, e.g. content-type. */
  headers?: Record<string, string>;
  now: Date;
}

/** Headers to send with the request (the host header is set by fetch itself). */
export function signS3Request(input: SignInput): Record<string, string> {
  const amzDate = input.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(input.body ?? "");
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const signed: [string, string][] = Object.entries({ ...headers, host: input.host }).sort(([a], [b]) => (a < b ? -1 : 1));
  const signedHeaders = signed.map(([k]) => k).join(";");
  const canonical = [input.method, input.path, "", ...signed.map(([k, v]) => `${k}:${v}`), "", signedHeaders, payloadHash].join("\n");
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}
