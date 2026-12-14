import { marked } from "marked";
import { DOC_SLUG_RE, isMarkdown, normalizeDocPath } from "../shared/docs";
import * as db from "./db";

// Shared files are arbitrary HTML on the app's own origin. The sandbox (without allow-same-origin) gives
// each page an opaque origin, so its scripts can't read the app's cookies or call /api with a session.
const SANDBOX =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

function baseHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({
    "Content-Security-Policy": SANDBOX,
    // Pages run in an opaque origin, so fetch() of sibling files and module scripts are cross-origin.
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    // Keep the unguessable slug out of Referer headers when a share links elsewhere.
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "no-cache",
    ...extra,
  });
}

const notFound = () =>
  new Response("Not found\n", { status: 404, headers: baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }) });

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

const PAGE_CSS = `
:root{color-scheme:light dark;--fg:#1f2328;--muted:#59636e;--bg:#fff;--border:#d1d9e0;--code:#f6f8fa;--link:#0969da}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#9198a1;--bg:#0d1117;--border:#3d444d;--code:#151b23;--link:#4493f8}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:52rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
a{color:var(--link)}
h1,h2,h3,h4{line-height:1.25;margin:1.6em 0 .6em}
h1{font-size:2em;border-bottom:1px solid var(--border);padding-bottom:.3em}
h2{font-size:1.5em;border-bottom:1px solid var(--border);padding-bottom:.3em}
main>:first-child{margin-top:0}
code,pre{font:.875em/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
:not(pre)>code{background:var(--code);padding:.15em .35em;border-radius:6px}
pre{background:var(--code);padding:1rem;border-radius:8px;overflow:auto}
blockquote{margin:0;padding:0 1em;color:var(--muted);border-left:.25em solid var(--border)}
table{border-collapse:collapse;display:block;overflow:auto}
th,td{border:1px solid var(--border);padding:.4em .8em}
img{max-width:100%}
hr{border:0;border-top:1px solid var(--border);margin:2em 0}
ul.files{list-style:none;padding:0}ul.files li{padding:.3em 0;border-bottom:1px solid var(--border)}
.muted{color:var(--muted)}`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style></head><body><main>${body}</main></body></html>`;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

function listing(doc: db.DocRow, files: db.DocFileRow[]): string {
  const items = files
    .map((f) => `<li><a href="${escapeHtml(encodePath(f.path))}">${escapeHtml(f.path)}</a> <span class="muted">${formatSize(f.size)}</span></li>`)
    .join("");
  return page(doc.title, `<h1>${escapeHtml(doc.title)}</h1><ul class="files">${items}</ul>`);
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function serveFile(request: Request, env: Env, url: URL, doc: db.DocRow, file: db.DocFileRow): Promise<Response> {
  const render = isMarkdown(file.content_type) && !url.searchParams.has("raw");
  const etag = render ? file.etag.replace(/"$/, '-md"') : file.etag;
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: baseHeaders({ ETag: etag }) });

  const obj = await env.BUCKET.get(db.docPrefix(doc.id, doc.version) + file.path);
  if (!obj) return notFound();
  let res: Response;
  if (render) {
    const html = page(doc.entry === file.path ? doc.title : file.path, await marked.parse(await obj.text(), { async: true }));
    res = new Response(html, { headers: baseHeaders({ "Content-Type": "text/html; charset=utf-8", ETag: etag }) });
  } else {
    const contentType = isMarkdown(file.content_type) ? "text/plain; charset=utf-8" : file.content_type;
    res = new Response(obj.body, {
      headers: baseHeaders({ "Content-Type": contentType, "Content-Length": String(file.size), ETag: etag }),
    });
  }
  return request.method === "HEAD" ? new Response(null, res) : res;
}

// GET /d/<slug>/[path]. Every miss is the same plain 404, so nothing confirms that a slug exists.
export async function serveDoc(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: baseHeaders({ Allow: "GET, HEAD" }) });
  }
  const rest = url.pathname.slice("/d/".length);
  const slash = rest.indexOf("/");
  const slug = slash < 0 ? rest : rest.slice(0, slash);
  if (!DOC_SLUG_RE.test(slug)) return notFound();
  // Relative links in a share only resolve against /d/<slug>/, so add the slash.
  if (slash < 0) return Response.redirect(`${url.origin}/d/${slug}/${url.search}`, 301);

  const path = decode(rest.slice(slash + 1));
  if (path === null) return notFound();
  const doc = await db.findDocBySlug(env.DB, slug);
  if (!doc) return notFound();

  if (path === "") {
    if (doc.entry) {
      const entry = await db.findDocFile(env.DB, doc.id, doc.entry);
      return entry ? serveFile(request, env, url, doc, entry) : notFound();
    }
    const html = listing(doc, await db.listDocFiles(env.DB, doc.id));
    return new Response(request.method === "HEAD" ? null : html, { headers: baseHeaders({ "Content-Type": "text/html; charset=utf-8" }) });
  }

  // A folder URL ("guide/") serves that folder's index file.
  const candidates = path.endsWith("/") ? [`${path}index.html`, `${path}index.htm`, `${path}index.md`] : [path];
  for (const candidate of candidates) {
    const clean = normalizeDocPath(candidate);
    const file = clean && (await db.findDocFile(env.DB, doc.id, clean));
    if (file) return serveFile(request, env, url, doc, file);
  }
  return notFound();
}
