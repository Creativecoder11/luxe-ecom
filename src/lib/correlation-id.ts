/** Request id header. Set by the proxy for /admin and /account (any value sent by the client is replaced there). Pure. */
export const REQUEST_ID_HEADER = "x-request-id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Only a UUID is accepted, so nothing else can reach the audit log or a log line this way. */
export function correlationFromHeader(value: string | null | undefined): string | null {
  return value && UUID.test(value) ? value.toLowerCase() : null;
}
