import { messageOf, type CoreMessage, type FetchStub } from "./messages.ts";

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

/** Fetches with Node's own fetch, and gives the response as the core reads it. */
export async function fromNetwork(url: string, message: CoreMessage): Promise<string> {
  const response = await fetch(url, {
    method: message.method,
    headers: message.headers,
    body:
      message.bytes !== undefined
        ? Buffer.from(message.bytes, "base64")
        : (message.body ?? undefined),
  });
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
    url: response.url,
    headers: [...response.headers],
    ...body,
  });
}

/** The code and message a failed fetch answers with. Node's fetch fails with "fetch failed", and the reason as its cause. */
export function networkFailure(error: unknown): { code: string; message: string } {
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
