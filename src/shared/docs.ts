// Doc shares: static artifacts (HTML, Markdown and their assets) served at /d/<slug>/.

export const DOC_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const DOC_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const DOC_MAX_FILES = 200;
export const DOC_PATH_MAX = 300;
export const DOC_TITLE_MAX = 200;

export type DocFileDto = { path: string; contentType: string; size: number };

export type DocDto = {
  slug: string;
  url: string;
  title: string;
  entry: string;
  size: number;
  fileCount: number;
  createdAt: number;
  updatedAt: number;
};

export type DocDetailDto = DocDto & { files: DocFileDto[] };

export type ApiTokenDto = { id: string; name: string; prefix: string; createdAt: number; lastUsedAt: number | null };
export type NewApiTokenDto = ApiTokenDto & { token: string };

// The random suffix is the only thing keeping a share private, so it carries ~51 bits.
const SUFFIX_LEN = 10;
const NAME_MAX = 48;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const DOC_SLUG_RE = new RegExp(`^(?:[a-z0-9]+-){1,${NAME_MAX}}[a-z0-9]{${SUFFIX_LEN}}$`);

export function docUrl(origin: string, slug: string): string {
  return `${origin}/d/${slug}/`;
}

export function slugifyName(raw: string): string {
  const base = raw.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const name = base
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,8}$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, NAME_MAX)
    .replace(/-+$/, "");
  return name || "doc";
}

export function randomSuffix(len = SUFFIX_LEN): string {
  let out = "";
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      // 252 is the largest multiple of 36 below 256; rejecting the rest keeps every character equally likely.
      if (b < 252 && out.length < len) out += ALPHABET[b % 36];
    }
  }
  return out;
}

export function makeSlug(name: string): string {
  return `${slugifyName(name)}-${randomSuffix()}`;
}

// Returns the cleaned relative path, or null if it could escape the share or confuse URL handling.
export function normalizeDocPath(raw: string): string | null {
  const path = raw.replace(/^(?:\.\/)+/, "");
  if (!path || path.length > DOC_PATH_MAX) return null;
  if (/[\x00-\x1f\x7f\\?#%]/.test(path)) return null;
  const segments = path.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  return path;
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  wasm: "application/wasm",
};

export function contentTypeFor(path: string, head?: Uint8Array): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  const known = ext ? TYPES[ext] : undefined;
  if (known) return known;
  // Unknown extension: text unless there's a NUL byte near the start.
  return head && head.subarray(0, 8192).includes(0) ? "application/octet-stream" : "text/plain; charset=utf-8";
}

export const isMarkdown = (contentType: string) => contentType.startsWith("text/markdown");
export const isHtml = (contentType: string) => contentType.startsWith("text/html");

// The file served at /d/<slug>/, or null when the share should show its file list instead.
export function chooseEntry(paths: string[]): string | null {
  for (const p of ["index.html", "index.htm", "index.md"]) if (paths.includes(p)) return p;
  return paths.length === 1 ? paths[0]! : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

export function extractTitle(contentType: string, text: string): string | null {
  let title: string | undefined;
  if (isHtml(contentType)) {
    title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1]?.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITIES[e]!);
  } else if (isMarkdown(contentType)) {
    title = /^#[ \t]+(.+?)[ \t#]*$/m.exec(text)?.[1];
  }
  const clean = title?.replace(/\s+/g, " ").trim().slice(0, DOC_TITLE_MAX);
  return clean || null;
}
