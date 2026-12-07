import "server-only";
import { isValidStorageKey, type StorageDriver } from "./index";
import { encodeSegment, signS3Request } from "./sigv4";

export interface S3Config {
  /** e.g. https://s3.ap-southeast-1.amazonaws.com or https://<ref>.supabase.co/storage/v1/s3 */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const TIMEOUT_MS = 20_000;

/**
 * S3-compatible object storage (AWS S3, Cloudflare R2, MinIO, Supabase Storage) with path-style URLs.
 * The bucket stays private: files are served through /media, which checks the database first.
 */
export class S3Storage implements StorageDriver {
  readonly name = "s3";
  private readonly base: URL;

  constructor(private readonly config: S3Config) {
    this.base = new URL(config.endpoint);
  }

  private async request(method: "GET" | "PUT" | "DELETE", key: string, body: Uint8Array | null, headers: Record<string, string> = {}): Promise<Response> {
    if (!isValidStorageKey(key)) throw new Error("Invalid storage key");
    const prefix = this.base.pathname.replace(/\/+$/, "");
    const path = `${prefix}/${encodeSegment(this.config.bucket)}/${key.split("/").map(encodeSegment).join("/")}`;
    const signed = signS3Request({
      method,
      path,
      host: this.base.host,
      region: this.config.region,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      body,
      headers,
      now: new Date(),
    });
    return fetch(`${this.base.origin}${path}`, {
      method,
      headers: signed,
      body: body ? new Uint8Array(body) : undefined,
      cache: "no-store",
      // A redirect would resend a signed request to another host.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  /** The provider's response text may repeat request details, so errors carry only the status. */
  private async fail(action: string, response: Response): Promise<never> {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`S3 ${action} failed with HTTP ${response.status}`);
  }

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    const response = await this.request("PUT", key, data, { "content-type": contentType });
    if (!response.ok) return this.fail("put", response);
    await response.body?.cancel().catch(() => undefined);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const response = await this.request("GET", key, null);
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) return this.fail("get", response);
    return new Uint8Array(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const response = await this.request("DELETE", key, null);
    if (!response.ok && response.status !== 404) return this.fail("delete", response);
    await response.body?.cancel().catch(() => undefined);
  }
}
