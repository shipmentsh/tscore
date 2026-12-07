import { CoreError } from "../host/errors.ts";
import { needsURL, origin } from "./grants.ts";
import { messageOf, type CoreMessage, type FetchStub } from "./messages.ts";

const MAX_REDIRECTS = 20;
const CREDENTIALS = new Set(["authorization", "cookie", "proxy-authorization"]);
const BODY_HEADERS = new Set([
  "content-type",
  "content-length",
  "content-encoding",
  "content-language",
  "content-location",
]);

/** The answer stubbed for the URL's longest prefix, or null when the fetch goes to the network. */
export function stubbed(
  url: string,
  fetches: Map<string, FetchStub> | undefined,
): { ok: boolean; value: string } | null {
  const prefix = [...(fetches?.keys() ?? [])]
    .filter((candidate) => url.startsWith(candidate))
    .sort((a, b) => b.length - a.length)[0];
  if (prefix === undefined) return null;
  const stub = fetches!.get(prefix)!;
  if ("fail" in stub) {
    const message = stub.message ?? `${stub.fail} (stubbed for ${prefix})`;
    return { ok: false, value: JSON.stringify({ code: stub.fail, message }) };
  }
  const body =
    stub.bytes !== undefined
      ? { bytes: Buffer.from(stub.bytes).toString("base64") }
      : { body: stub.body ?? (stub.json === undefined ? "" : JSON.stringify(stub.json)) };
  const headers = Object.entries(
    stub.headers ?? (stub.json === undefined ? {} : { "content-type": "application/json" }),
  );
  return {
    ok: true,
    value: JSON.stringify({ status: stub.status ?? 200, statusText: "", url, headers, ...body }),
  };
}

/** Fetches with Node's own fetch, following redirects manually so each hop is checked against grants. */
export async function fromNetwork(
  initialUrl: string,
  message: CoreMessage,
  grants?: string[],
  signal?: AbortSignal,
): Promise<string> {
  let currentUrl = new URL(initialUrl).href;
  let method = (message.method ?? "GET").toUpperCase();
  const firstOrigin = origin(currentUrl);
  let crossedOrigin = false;
  let changedToGet = false;
  const rawBody =
    message.bytes !== undefined
      ? Buffer.from(message.bytes, "base64")
      : (message.body ?? undefined);

  for (let hops = 0; ; hops++) {
    const headers = (message.headers ?? []).filter(([name]) => {
      const lower = name.toLowerCase();
      return !(
        (crossedOrigin && CREDENTIALS.has(lower)) ||
        (changedToGet && BODY_HEADERS.has(lower))
      );
    });
    const response = await fetch(currentUrl, {
      method,
      headers,
      body: changedToGet ? undefined : rawBody,
      redirect: "manual",
      signal,
    });
    const location = response.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(response.status) && location !== null) {
      await response.body?.cancel();
      if (hops === MAX_REDIRECTS)
        throw new CoreError("error", `${initialUrl} redirected more than ${MAX_REDIRECTS} times`);
      const nextUrl = new URL(location, currentUrl).href;
      const refused = needsURL(grants, "net.fetch", nextUrl);
      if (refused !== null) throw new CoreError("refused", refused);
      if (
        (response.status === 303 && method !== "GET" && method !== "HEAD") ||
        (response.status <= 302 && method === "POST")
      ) {
        method = "GET";
        changedToGet = true;
      }
      if (origin(nextUrl) !== firstOrigin) crossedOrigin = true;
      currentUrl = nextUrl;
      continue;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    let body: { body: string } | { bytes: string };
    try {
      body = { body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      body = { bytes: bytes.toString("base64") };
    }
    return JSON.stringify({
      status: response.status,
      statusText: response.statusText,
      url: currentUrl,
      headers: [...response.headers],
      ...body,
    });
  }
}

/** The code and message a failed fetch answers with. Node's fetch fails with "fetch failed", and the reason as its cause. */
export function networkFailure(error: unknown): { code: string; message: string } {
  if (error instanceof CoreError) return { code: error.code, message: error.message };
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  const code = cause?.code ?? "";
  return {
    code: /TIMEOUT/.test(code)
      ? "timeout"
      : /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/.test(code)
        ? "offline"
        : "error",
    message: cause?.message ?? messageOf(error),
  };
}
