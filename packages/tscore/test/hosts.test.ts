import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vite-plus/test";

import { fromNetwork } from "../src/node/fetch.ts";
import { needsURL } from "../src/node/grants.ts";
import { NodeHost } from "../src/node/host.ts";

type Seen = { url: string; method: string; body: unknown; headers: Record<string, string> };

/** Mocks fetch with redirects from `hops` (URL → [status, location]), recording each request. */
function redirects(hops: Record<string, [number, string]>): { seen: Seen[]; restore(): void } {
  const seen: Seen[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const headers = Object.fromEntries(new Headers(init?.headers));
    seen.push({ url, method: init?.method ?? "GET", body: init?.body, headers });
    const hop = hops[url];
    return hop
      ? new Response(null, { status: hop[0], headers: { location: hop[1] } })
      : new Response("done");
  });
  return { seen, restore: () => spy.mockRestore() };
}

const credentials = [
  ["Authorization", "Bearer a"],
  ["Cookie", "s=1"],
  ["Proxy-Authorization", "Basic p"],
  ["Content-Type", "text/plain"],
  ["Content-Language", "en"],
] as [string, string][];

test("redirects drop credentials for good once they leave the origin", async () => {
  const mock = redirects({
    "https://a.example/1": [307, "https://a.example/2"],
    "https://a.example/2": [307, "https://b.example/3"],
    "https://b.example/3": [307, "https://a.example/4"],
  });
  try {
    await fromNetwork("https://a.example/1", {
      op: "fetch",
      method: "PUT",
      headers: credentials,
      body: "x",
    });
    expect(
      mock.seen.map((hop) => [hop.headers.cookie, hop.headers["proxy-authorization"]]),
    ).toEqual([
      ["s=1", "Basic p"],
      ["s=1", "Basic p"],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(mock.seen.map((hop) => hop.headers.authorization)).toEqual([
      "Bearer a",
      "Bearer a",
      undefined,
      undefined,
    ]);
    expect(mock.seen.every((hop) => hop.method === "PUT" && hop.body === "x")).toBe(true);
  } finally {
    mock.restore();
  }
});

test("redirects change the method as the fetch spec does", async () => {
  const cases: [number, string, string][] = [
    [301, "POST", "GET"],
    [302, "POST", "GET"],
    [301, "PUT", "PUT"],
    [302, "DELETE", "DELETE"],
    [303, "PUT", "GET"],
    [303, "HEAD", "HEAD"],
    [307, "POST", "POST"],
    [308, "PATCH", "PATCH"],
  ];
  for (const [status, asked, after] of cases) {
    const mock = redirects({ "https://a.example/from": [status, "https://a.example/to"] });
    try {
      const body = asked === "HEAD" ? undefined : "x";
      await fromNetwork("https://a.example/from", {
        op: "fetch",
        method: asked,
        headers: credentials,
        body,
      });
      const hop = mock.seen[1]!;
      expect([status, hop.method]).toEqual([status, after]);
      const changed = after !== asked;
      expect(hop.body).toBe(changed ? undefined : body);
      expect(hop.headers["content-type"]).toBe(changed ? undefined : "text/plain");
      expect(hop.headers["content-language"]).toBe(changed ? undefined : "en");
      expect(hop.headers.authorization).toBe("Bearer a");
    } finally {
      mock.restore();
    }
  }
});

test("grant prefixes are normalized like the URLs they cover", () => {
  const allowed = (grant: string, url: string) =>
    needsURL([`net.fetch ${grant}`], "net.fetch", url);
  expect(allowed("https://API.example.com/v1", "https://api.example.com/v1/notes")).toBeNull();
  expect(allowed("https://example.com:443/x", "https://example.com/x/y")).toBeNull();
  expect(allowed("https://e.com/ü", "https://e.com/ü/a")).toBeNull();
  expect(allowed("https://bücher.example", "https://xn--bcher-kva.example/a")).toBeNull();
  expect(allowed("https://[::1]:8080/a", "https://[0:0:0:0:0:0:0:1]:8080/a/b")).toBeNull();
  expect(allowed("https://example.com", "https://example.com/a")).toBeNull();
  expect(allowed("https://example.com/v1", "https://example.com/v10")).not.toBeNull();
  expect(allowed("https://example.com/v1", "https://example.com/v1\t/../admin")).not.toBeNull();
});

test("dot segments are refused, encoded, between any separator, or with a path parameter", () => {
  const grants = ["net.fetch https://api.example.com/v1"];
  expect(needsURL(grants, "net.fetch", "https://api.example.com/v1/notes")).toBeNull();
  for (const path of [
    "../admin",
    "%2e%2e%2fadmin",
    "..%5cadmin",
    "..;/admin",
    "..;jsessionid=x/admin",
    ".;/x",
    "%2e%2e;/admin",
    "x/..",
  ])
    expect(needsURL(grants, "net.fetch", `https://api.example.com/v1/${path}`)).not.toBeNull();
  expect(needsURL(grants, "net.fetch", "https://api.example.com/v1/a;b/..x?q=/../")).toBeNull();
});

test("a redirect to a URL no grant covers is refused", async () => {
  const mock = redirects({ "https://a.example/go": [302, "https://b.example/"] });
  try {
    await expect(
      fromNetwork("https://a.example/go", { op: "fetch", method: "GET" }, [
        "net.fetch https://a.example",
      ]),
    ).rejects.toMatchObject({ code: "refused" });
    expect(mock.seen.map((request) => request.url)).toEqual(["https://a.example/go"]);
  } finally {
    mock.restore();
  }
});

test("a cancelled fetch gets no answer, and cancelling after the answer does nothing", async () => {
  const server = createServer((request, response) => {
    setTimeout(() => response.end("late"), request.url === "/slow" ? 300 : 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const answers: { id: number }[] = [];
  const host = new NodeHost({ receive: (json) => answers.push(JSON.parse(json)) });
  const fetches = (host as unknown as { io: { fetches: Map<number, AbortController> } }).io.fetches;
  try {
    host.handle({ op: "fetch", id: 7, url: `http://127.0.0.1:${port}/slow` });
    await vi.waitFor(() => expect(fetches.has(7)).toBe(true));
    host.handle({ op: "fetch.cancel", target: 7 });
    await vi.waitFor(() => expect(fetches.size).toBe(0));
    expect(host.inFlight).toBe(0);

    host.handle({ op: "fetch", id: 8, url: `http://127.0.0.1:${port}/fast` });
    await vi.waitFor(() => expect(answers.some((answer) => answer.id === 8)).toBe(true));
    host.handle({ op: "fetch.cancel", target: 8 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(answers.map((answer) => answer.id).filter((id) => id === 7 || id === 8)).toEqual([8]);
    expect(host.failures).toEqual([]);
  } finally {
    server.close();
  }
});

test("a failed file write leaves no temporary file behind", () => {
  const storage = mkdtempSync(join(tmpdir(), "tscore-files-"));
  const answers: { id: number; ok: boolean }[] = [];
  const host = new NodeHost({ storage, receive: (json) => answers.push(JSON.parse(json)) });
  try {
    mkdirSync(join(storage, "files", "taken", "inside"), { recursive: true });
    host.handle({ op: "file.write", id: 1, path: "app:/taken", data: "aGk=" });
    expect(readdirSync(join(storage, "files"))).toEqual(["taken"]);
    host.handle({ op: "file.read", id: 2, path: "app:/missing" });
    expect(existsSync(join(storage, "files", "missing"))).toBe(false);
    expect(host.failures).toHaveLength(1);
  } finally {
    rmSync(storage, { recursive: true, force: true });
  }
});
