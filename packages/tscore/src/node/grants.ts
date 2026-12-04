// The grants the core exports, checked as a native host checks them. Without grants, every request is allowed.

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
  if (grants === undefined || grants.some((line) => covers(line, kind, url))) return null;
  return missing(kind, origin(url));
}

function covers(line: string, kind: string, url: string): boolean {
  if (!line.startsWith(`${kind} `)) return false;
  const prefix = line.slice(kind.length + 1);
  return (
    url === prefix ||
    url.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`) ||
    url.startsWith(`${prefix}?`)
  );
}

function missing(kind: string, value: string): string {
  return `The core needs the grant "${kind} ${value}": add it to the grants its entry file exports`;
}

function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
