// Resolves a site-relative path against the build's base, so the app also works when it is
// served from a sub-path (for example a static host at /variation/).
const BASE: string = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
export const asset = (path: string): string => BASE + path;
