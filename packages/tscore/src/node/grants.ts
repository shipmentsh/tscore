// The grants the core exports, checked as a native host checks them. Without grants, every request is allowed.

// A segment that is `.` or `..`, also with a path parameter after it (`..;x`), as some servers cut segments at `;`.
const dotSegment = /(?:\/|%2f|\\|%5c)(?:%2e|\.){1,2}(?:\/|%2f|\\|%5c|;|$)/i;

/** Why a `kind value` request is refused, or null when a grant names it exactly. */
export function needs(grants: string[] | undefined, kind: string, value: string): string | null {
  if (grants === undefined || grants.includes(`${kind} ${value}`)) return null;
  return missing(kind, value);
}

/** Why a request for an app:/ path is refused, or null when a grant names its folder or a folder above it. */
export function needsFolder(
  grants: string[] | undefined,
  kind: string,
  path: string,
): string | null {
  if (grants === undefined) return null;
  const granted = grants
    .filter((line) => line.startsWith(`${kind} `))
    .map((line) => line.slice(kind.length + 1).replace(/\/$/, ""));
  if (granted.some((folder) => path === folder || path.startsWith(`${folder}/`))) return null;
  const folder = path.slice(0, path.lastIndexOf("/"));
  return missing(kind, folder === "app:" ? "app:/" : folder || path);
}

/** Why a request for a URL is refused, or null when a grant covers the URL, a path under it or its query. */
export function needsURL(grants: string[] | undefined, kind: string, url: string): string | null {
  if (grants === undefined) return null;
  const normalized = normalizeURL(url);
  if (normalized === null) return missing(kind, url);
  if (hasDotSegment(url) || hasDotSegment(normalized)) return missing(kind, origin(normalized));
  if (grants.some((line) => covers(line, kind, normalized))) return null;
  return missing(kind, origin(normalized));
}

function hasDotSegment(url: string): boolean {
  const path = url.split(/[?#]/, 1)[0] ?? "";
  return dotSegment.test(path);
}

function normalizeURL(url: string): string | null {
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

function covers(line: string, kind: string, url: string): boolean {
  if (!line.startsWith(`${kind} `)) return false;
  const granted = line.slice(kind.length + 1);
  const prefix = normalizeURL(granted) ?? granted;
  return (
    url === prefix ||
    url.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`) ||
    url.startsWith(`${prefix}?`)
  );
}

function missing(kind: string, value: string): string {
  return `The core needs the grant "${kind} ${value}": add it to the grants its entry file exports`;
}

export function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
