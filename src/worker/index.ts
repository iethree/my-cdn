import { DEFAULT_COLOR, HEX_RE } from "../shared/colors";
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN } from "../shared/password";
import { EMAIL_RE, MAX_UPLOAD_BYTES, NAME_RE, PAGE_SIZE, THUMB_WIDTHS, normalizeTag, TAG_RE, type AppConfig, type UploadEvent } from "../shared/types";
import { createAuth, planOf } from "./auth";
import * as db from "./db";
import { deletePrefix, handleDocsApi } from "./docs";
import { HttpError, json } from "./http";
import { processUpload } from "./images";
import { serveDoc } from "./serve-docs";
import { collectStats } from "./stats";
import { authenticateToken, bearerToken, createToken } from "./tokens";

const IMMUTABLE = "public, max-age=86400";

// Malformed percent-escapes would otherwise throw and surface as a 500.
function decode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/i/")) return await serveImage(request, env, ctx, url);
      if (url.pathname.startsWith("/d/")) return await serveDoc(request, env, url);
      if (url.pathname.startsWith("/api/auth/")) return await createAuth(env, url.origin).handler(request);
      if (url.pathname.startsWith("/api/")) return await handleApi(request, env, ctx, url);
      return env.ASSETS.fetch(request);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Internal error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

function cacheKey(origin: string, name: string, width?: number) {
  return new Request(`${origin}/i/${encodeURIComponent(name)}${width ? `?w=${width}` : ""}`);
}

async function purge(origin: string, names: string[]) {
  const cache = caches.default;
  await Promise.all(
    names.flatMap((n) => [undefined, ...THUMB_WIDTHS].map((w) => cache.delete(cacheKey(origin, n, w)))),
  );
}

async function serveImage(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
  const name = decode(url.pathname.slice(3));
  if (!name || !NAME_RE.test(name)) return new Response("Not found", { status: 404 });
  const w = Number(url.searchParams.get("w"));
  const width = (THUMB_WIDTHS as readonly number[]).includes(w) ? w : undefined;

  const cache = caches.default;
  const key = cacheKey(url.origin, name, width);
  let res = await cache.match(key);
  if (!res) {
    const img = await db.findRowByName(env.DB, name);
    const obj = img && (await env.BUCKET.get(img.key));
    if (!img || !obj) return new Response("Not found", { status: 404 });
    const headers = new Headers({
      "Content-Type": img.content_type,
      "Cache-Control": IMMUTABLE,
      ETag: width ? `"${obj.etag}-${width}"` : obj.httpEtag,
      // Control characters (possible in API-supplied filenames) make the header invalid.
      "Content-Disposition": `inline; filename="${img.original_name.replace(/[\x00-\x1f\x7f"\\]/g, "")}"`,
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    });
    if (width && Math.max(img.width, img.height) > width) {
      const out = await env.IMAGES.input(obj.body)
        .transform({ width, height: width, fit: "scale-down" })
        .output({ format: img.content_type as "image/jpeg", quality: 80, anim: img.content_type === "image/gif" });
      res = new Response(out.image(), { headers });
    } else {
      res = new Response(obj.body, { headers });
    }
    ctx.waitUntil(cache.put(key, res.clone()));
  }

  if (request.headers.get("If-None-Match") === res.headers.get("ETag")) {
    return new Response(null, { status: 304, headers: res.headers });
  }
  if (url.searchParams.has("download")) {
    res = new Response(res.body, res);
    res.headers.set("Content-Disposition", res.headers.get("Content-Disposition")!.replace("inline", "attachment"));
  }
  return request.method === "HEAD" ? new Response(null, res) : res;
}

function ndjson(ctx: ExecutionContext, run: (emit: (e: UploadEvent) => Promise<void>) => Promise<UploadEvent>) {
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const emit = (e: UploadEvent) => writer.write(enc.encode(`${JSON.stringify(e)}\n`));
  ctx.waitUntil(
    (async () => {
      try {
        await emit(await run(emit));
      } catch (e) {
        await emit({ stage: "error", message: e instanceof HttpError ? e.message : "Processing failed" });
        if (!(e instanceof HttpError)) console.error(e);
      } finally {
        await writer.close();
      }
    })(),
  );
  return new Response(readable, {
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function pageLimit(url: URL): number {
  const n = Number(url.searchParams.get("limit"));
  return Number.isInteger(n) && n > 0 ? Math.min(n, PAGE_SIZE) : PAGE_SIZE;
}

function parseTags(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(",") : [];
  const tags = new Set<string>();
  for (const t of raw) {
    if (typeof t !== "string") continue;
    const n = normalizeTag(t);
    if (n && TAG_RE.test(n)) tags.add(n);
  }
  if (tags.size > 50) throw new HttpError(400, "Too many tags");
  return [...tags];
}

function requireName(value: unknown): string {
  if (typeof value !== "string" || !NAME_RE.test(value)) {
    throw new HttpError(400, "Names may only contain letters, numbers, dots, dashes and underscores");
  }
  return value;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new HttpError(400, "Invalid JSON body");
  return body as Record<string, unknown>;
}

async function handleApi(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const decoded = url.pathname.slice(5).split("/").filter(Boolean).map(decode);
  if (decoded.includes(null)) throw new HttpError(400, "Malformed URL");
  const parts = decoded as string[];
  const method = request.method;

  if (method === "GET" && parts[0] === "config" && parts.length === 1) {
    const color = HEX_RE.test(env.APP_COLOR ?? "") ? env.APP_COLOR.toLowerCase() : DEFAULT_COLOR;
    return Response.json({ name: env.APP_NAME, color, plan: planOf(env) } satisfies AppConfig, { headers: { "Cache-Control": "no-cache" } });
  }

  if (method === "GET" && parts[0] === "tags") {
    if (parts.length === 1) return json(await db.listTags(env.DB));
    if (parts.length === 2) {
      const tag = normalizeTag(parts[1]!);
      return json({ tag, ...(await db.listPage(env.DB, { tag }, url.searchParams.get("cursor"), pageLimit(url))) });
    }
  }

  if (method === "GET" && parts[0] === "images" && parts.length === 1) {
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
    return json(await db.listPage(env.DB, { q }, url.searchParams.get("cursor"), pageLimit(url)));
  }

  // API tokens (the cdn-share CLI) only reach /api/docs. A bearer token isn't sent automatically by
  // browsers, so those requests skip the Origin check that protects cookie sessions from CSRF.
  const bearer = bearerToken(request);
  let userId: string;
  if (bearer) {
    if (parts[0] !== "docs") throw new HttpError(403, "API tokens can only be used for /api/docs");
    const owner = await authenticateToken(env, ctx, bearer);
    if (!owner) throw new HttpError(401, "Invalid or revoked API token");
    userId = owner.userId;
  } else {
    if (method !== "GET" && request.headers.get("Origin") !== url.origin) throw new HttpError(403, "Bad origin");
    const session = await createAuth(env, url.origin).api.getSession({ headers: request.headers });
    if (!session) throw new HttpError(401, "Sign in required");
    userId = session.user.id;
  }

  if (parts[0] === "tokens") {
    if (method === "GET" && parts.length === 1) return json(await db.listTokens(env.DB, userId));
    if (method === "POST" && parts.length === 1) return json(await createToken(env, userId, (await readBody(request)).name), 201);
    if (method === "DELETE" && parts.length === 2) {
      if (!(await db.deleteToken(env.DB, userId, parts[1]!))) throw new HttpError(404, "Token not found");
      return json(await db.listTokens(env.DB, userId));
    }
    throw new HttpError(404, "Not found");
  }

  if (parts[0] === "docs") return await handleDocsApi(request, env, ctx, url, userId, parts[1], parts.length > 2);

  if (method === "GET" && parts[0] === "stats" && parts.length === 1) return json(await collectStats(env));

  if (parts[0] === "users") {
    if (method === "GET" && parts.length === 1) return json(await db.listUsers(env.DB));
    if (method === "POST" && parts.length === 1) {
      const body = await readBody(request);
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, "Enter a valid email address");
      let hash: string | undefined;
      if (planOf(env) === "free") {
        const password = typeof body.password === "string" ? body.password : "";
        if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
          throw new HttpError(400, `Password must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`);
        }
        hash = await hashPassword(password);
      }
      await env.DB.batch(db.userInsert(env.DB, email, hash));
      return json(await db.listUsers(env.DB));
    }
    if (method === "DELETE" && parts.length === 2) {
      if (parts[1] === userId) throw new HttpError(400, "You can't remove yourself");
      if ((await db.countUsers(env.DB)) <= 1) throw new HttpError(400, "Can't remove the last user");
      // The D1 cascade drops the user's doc rows, so collect their R2 prefixes first.
      const prefixes = await db.docPrefixesForUser(env.DB, parts[1]!);
      await db.deleteUser(env.DB, parts[1]!);
      ctx.waitUntil(Promise.all(prefixes.map((p) => deletePrefix(env, p))));
      return json(await db.listUsers(env.DB));
    }
    throw new HttpError(404, "Not found");
  }

  if (parts[0] !== "images") throw new HttpError(404, "Not found");
  const [, id, sub, subId] = parts;

  if (!id) {
    if (method === "POST") {
      if (Number(request.headers.get("Content-Length")) > MAX_UPLOAD_BYTES + 4096) throw new HttpError(413, "File is larger than 25 MB");
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new HttpError(400, "Missing file");
      const tags = parseTags(form.get("tags"));
      return ndjson(ctx, async (emit) => ({ stage: "done", image: await processUpload(env, file, tags, emit) }));
    }
  }

  if (id && !sub) {
    const row = await db.findRowById(env.DB, id);
    if (!row) throw new HttpError(404, "Image not found");
    const image = (await db.hydrate(env.DB, [row]))[0]!;
    if (method === "GET") return json(image);
    if (method === "PATCH") {
      const body = await readBody(request);
      if (body.name !== undefined && body.name !== image.name) {
        const name = requireName(body.name);
        if (await db.nameTaken(env.DB, name, id)) throw new HttpError(409, "That name is already in use");
        if (image.aliases.includes(name)) await db.removeAlias(env.DB, id, name);
        await db.rename(env.DB, id, name);
        ctx.waitUntil(purge(url.origin, [image.name]));
      }
      if (body.tags !== undefined) await db.setTags(env.DB, id, parseTags(body.tags));
      return json(await db.getImage(env.DB, id));
    }
    if (method === "DELETE") {
      await db.deleteImage(env.DB, id);
      ctx.waitUntil(Promise.all([env.BUCKET.delete(row.key), purge(url.origin, [image.name, ...image.aliases])]));
      return json({ ok: true });
    }
  }

  if (id && sub === "aliases") {
    const image = await db.getImage(env.DB, id);
    if (!image) throw new HttpError(404, "Image not found");
    if (method === "POST" && !subId) {
      const name = requireName((await readBody(request)).name);
      if (name === image.name || (await db.nameTaken(env.DB, name))) throw new HttpError(409, "That name is already in use");
      await db.addAlias(env.DB, id, name);
      return json(await db.getImage(env.DB, id));
    }
    if (method === "DELETE" && subId) {
      await db.removeAlias(env.DB, id, subId);
      ctx.waitUntil(purge(url.origin, [subId]));
      return json(await db.getImage(env.DB, id));
    }
  }

  throw new HttpError(404, "Not found");
}
