import {
  chooseEntry,
  contentTypeFor,
  DOC_MAX_FILE_BYTES,
  DOC_MAX_FILES,
  DOC_MAX_TOTAL_BYTES,
  DOC_SLUG_RE,
  DOC_TITLE_MAX,
  extractTitle,
  isHtml,
  isMarkdown,
  makeSlug,
  normalizeDocPath,
  type DocDetailDto,
} from "../shared/docs";
import * as db from "./db";
import { HttpError, json } from "./http";

const MB = 1024 * 1024;
const PUT_CONCURRENCY = 8;

type Upload = { name: string | null; title: string | null; files: { path: string; file: File }[] };

async function parseUpload(request: Request): Promise<Upload> {
  if (Number(request.headers.get("Content-Length")) > DOC_MAX_TOTAL_BYTES + MB) {
    throw new HttpError(413, `A share can be at most ${DOC_MAX_TOTAL_BYTES / MB} MB`);
  }
  const form = await request.formData().catch(() => {
    throw new HttpError(400, "Expected a multipart/form-data body");
  });
  const files: Upload["files"] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const entry of form.getAll("file")) {
    if (typeof entry === "string") continue;
    const path = normalizeDocPath(entry.name);
    if (!path) throw new HttpError(400, `Invalid file path: ${JSON.stringify(entry.name.slice(0, 100))}`);
    if (seen.has(path)) throw new HttpError(400, `Duplicate file path: ${path}`);
    if (entry.size > DOC_MAX_FILE_BYTES) throw new HttpError(413, `${path} is larger than ${DOC_MAX_FILE_BYTES / MB} MB`);
    seen.add(path);
    total += entry.size;
    files.push({ path, file: entry });
  }
  if (!files.length) throw new HttpError(400, "No files uploaded (send them as repeated \"file\" fields)");
  if (files.length > DOC_MAX_FILES) throw new HttpError(413, `A share can have at most ${DOC_MAX_FILES} files`);
  if (total > DOC_MAX_TOTAL_BYTES) throw new HttpError(413, `A share can be at most ${DOC_MAX_TOTAL_BYTES / MB} MB`);
  const text = (key: string) => {
    const v = form.get(key);
    return typeof v === "string" && v.trim() ? v.replace(/[\x00-\x1f\x7f]/g, " ").trim() : null;
  };
  return { name: text("name"), title: text("title")?.slice(0, DOC_TITLE_MAX) ?? null, files };
}

type Stored = { files: Omit<db.DocFileRow, "doc_id">[]; entry: string; title: string | null; size: number };

// Writes every file under the prefix; on any failure removes what was written and rethrows.
async function storeFiles(env: Env, prefix: string, upload: Upload): Promise<Stored> {
  const out: Stored["files"] = [];
  const queue = [...upload.files];
  try {
    await Promise.all(
      Array.from({ length: Math.min(PUT_CONCURRENCY, queue.length) }, async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const head = new Uint8Array(await item.file.slice(0, 8192).arrayBuffer());
          const contentType = contentTypeFor(item.path, head);
          const obj = await env.BUCKET.put(prefix + item.path, item.file, { httpMetadata: { contentType } });
          out.push({ path: item.path, content_type: contentType, size: item.file.size, etag: obj.httpEtag });
        }
      }),
    );
  } catch (e) {
    await deletePrefix(env, prefix);
    throw e;
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  const entry = chooseEntry(out.map((f) => f.path)) ?? "";
  let title: string | null = null;
  const entryFile = out.find((f) => f.path === entry);
  if (entryFile && (isHtml(entryFile.content_type) || isMarkdown(entryFile.content_type))) {
    const file = upload.files.find((f) => f.path === entry)!.file;
    title = extractTitle(entryFile.content_type, await file.slice(0, 256 * 1024).text());
  }
  return { files: out, entry, title, size: out.reduce((n, f) => n + f.size, 0) };
}

export async function deletePrefix(env: Env, prefix: string) {
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor, limit: 1000 });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

// ?format=text: tab-separated lines for the cdn-share shell script, which has no JSON parser.
const wantsText = (url: URL) => url.searchParams.get("format") === "text";
const textLines = (lines: string[]) =>
  new Response(lines.map((l) => `${l.replace(/[\r\n]+/g, " ")}\n`).join(""), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });

const newVersion = () => crypto.randomUUID().slice(0, 8);
const lastSegment = (p: string) => p.split("/").pop() ?? p;

function fallbackName(upload: Upload, stored: Stored): string {
  if (upload.name) return upload.name;
  if (stored.entry && !stored.entry.startsWith("index.")) return stored.entry;
  const tops = new Set(stored.files.map((f) => f.path.split("/")[0]));
  return tops.size === 1 && stored.files[0]!.path.includes("/") ? [...tops][0]! : "doc";
}

async function detail(env: Env, origin: string, row: db.DocRow): Promise<DocDetailDto> {
  const files = await db.listDocFiles(env.DB, row.id);
  return {
    ...db.docDto(origin, row),
    files: files.map((f) => ({ path: f.path, contentType: f.content_type, size: f.size })),
  };
}

async function ownedDoc(env: Env, userId: string, slug: string | undefined): Promise<db.DocRow> {
  const row = slug && DOC_SLUG_RE.test(slug) ? await db.findDocBySlug(env.DB, slug) : null;
  // Other users' shares answer 404 too, so the API never confirms that a slug exists.
  if (!row || row.owner_id !== userId) throw new HttpError(404, "Share not found");
  return row;
}

export async function handleDocsApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  userId: string,
  slug: string | undefined,
  extra: boolean,
): Promise<Response> {
  const method = request.method;
  if (extra) throw new HttpError(404, "Not found");

  if (!slug) {
    if (method === "GET") {
      const docs = (await db.listDocs(env.DB, userId)).map((r) => db.docDto(url.origin, r));
      if (!wantsText(url)) return json(docs);
      return textLines(docs.map((d) => [d.url, new Date(d.updatedAt).toISOString().slice(0, 16).replace("T", " "), d.fileCount, d.title].join("\t")));
    }
    if (method === "POST") {
      const upload = await parseUpload(request);
      const id = crypto.randomUUID();
      const version = newVersion();
      const prefix = db.docPrefix(id, version);
      const stored = await storeFiles(env, prefix, upload);
      const now = Date.now();
      const name = fallbackName(upload, stored);
      const row: db.DocRow = {
        id,
        slug: makeSlug(name),
        owner_id: userId,
        title: upload.title ?? stored.title ?? (stored.entry ? lastSegment(stored.entry) : name),
        entry: stored.entry,
        version,
        size: stored.size,
        file_count: stored.files.length,
        created_at: now,
        updated_at: now,
      };
      try {
        await db.insertDoc(env.DB, row, stored.files);
      } catch (e) {
        ctx.waitUntil(deletePrefix(env, prefix));
        throw e;
      }
      return json(await detail(env, url.origin, row), 201);
    }
    throw new HttpError(405, "Method not allowed");
  }

  const row = await ownedDoc(env, userId, slug);
  if (method === "GET") {
    const d = await detail(env, url.origin, row);
    // First line is the entry path (empty when the share has no index), then one file path per line.
    return wantsText(url) ? textLines([d.entry, ...d.files.map((f) => f.path)]) : json(d);
  }
  if (method === "PUT") {
    const upload = await parseUpload(request);
    const version = newVersion();
    const prefix = db.docPrefix(row.id, version);
    const stored = await storeFiles(env, prefix, upload);
    const next: db.DocRow = {
      ...row,
      title: upload.title ?? stored.title ?? (stored.entry ? lastSegment(stored.entry) : row.title),
      entry: stored.entry,
      version,
      size: stored.size,
      file_count: stored.files.length,
      updated_at: Date.now(),
    };
    let swapped = false;
    try {
      swapped = await db.replaceDoc(env.DB, next, row.version, stored.files);
    } finally {
      if (!swapped) ctx.waitUntil(deletePrefix(env, prefix));
    }
    if (!swapped) throw new HttpError(409, "The share changed or was deleted during the upload; try again");
    ctx.waitUntil(deletePrefix(env, db.docPrefix(row.id, row.version)));
    return json(await detail(env, url.origin, next));
  }
  if (method === "DELETE") {
    await db.deleteDoc(env.DB, row.id);
    ctx.waitUntil(deletePrefix(env, `d/${row.id}/`));
    return json({ ok: true });
  }
  throw new HttpError(405, "Method not allowed");
}
