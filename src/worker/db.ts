import { docUrl, type ApiTokenDto, type DocDto } from "../shared/docs";
import { PAGE_SIZE, type ImageDto, type ImagePage, type TagDto, type UserDto } from "../shared/types";

export type ImageRow = {
  id: string;
  name: string;
  original_name: string;
  key: string;
  content_type: string;
  size: number;
  width: number;
  height: number;
  created_at: number;
};

const COLS = "id, name, original_name, key, content_type, size, width, height, created_at";
const SELECT = `SELECT ${COLS} FROM image`;
const CHUNK = 90;

function toDto(row: ImageRow, tags: string[], aliases: string[]): ImageDto {
  return {
    id: row.id,
    name: row.name,
    originalName: row.original_name,
    contentType: row.content_type,
    size: row.size,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
    tags,
    aliases,
  };
}

export async function hydrate(db: D1Database, rows: ImageRow[]): Promise<ImageDto[]> {
  const tags = new Map<string, string[]>();
  const aliases = new Map<string, string[]>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const ids = rows.slice(i, i + CHUNK).map((r) => r.id);
    const ph = ids.map(() => "?").join(",");
    const [t, a] = await db.batch<{ id: string; name: string }>([
      db
        .prepare(
          `SELECT it.image_id AS id, t.name FROM image_tag it JOIN tag t ON t.id = it.tag_id WHERE it.image_id IN (${ph}) ORDER BY t.name`,
        )
        .bind(...ids),
      db.prepare(`SELECT image_id AS id, name FROM image_alias WHERE image_id IN (${ph}) ORDER BY name`).bind(...ids),
    ]);
    for (const r of t!.results) tags.set(r.id, [...(tags.get(r.id) ?? []), r.name]);
    for (const r of a!.results) aliases.set(r.id, [...(aliases.get(r.id) ?? []), r.name]);
  }
  return rows.map((r) => toDto(r, tags.get(r.id) ?? [], aliases.get(r.id) ?? []));
}

export function findRowByName(db: D1Database, name: string) {
  return db
    .prepare(`${SELECT} WHERE name = ?1 OR id IN (SELECT image_id FROM image_alias WHERE name = ?1) LIMIT 1`)
    .bind(name)
    .first<ImageRow>();
}

export function findRowById(db: D1Database, id: string) {
  return db.prepare(`${SELECT} WHERE id = ?`).bind(id).first<ImageRow>();
}

export async function getImage(db: D1Database, id: string): Promise<ImageDto | null> {
  const row = await findRowById(db, id);
  return row ? (await hydrate(db, [row]))[0]! : null;
}

type Filter = { q?: string; tag?: string };

function filterSql({ q, tag }: Filter): { where: string[]; binds: unknown[] } {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(
      `(name LIKE ? ESCAPE '\\' OR original_name LIKE ? ESCAPE '\\'
        OR id IN (SELECT image_id FROM image_alias WHERE name LIKE ? ESCAPE '\\')
        OR id IN (SELECT it.image_id FROM image_tag it JOIN tag t ON t.id = it.tag_id WHERE t.name LIKE ? ESCAPE '\\'))`,
    );
    binds.push(like, like, like, like);
  }
  if (tag) {
    where.push("id IN (SELECT it.image_id FROM image_tag it JOIN tag t ON t.id = it.tag_id WHERE t.name = ?)");
    binds.push(tag);
  }
  return { where, binds };
}

const CURSOR_RE = /^(\d{1,16}):([0-9a-f-]{36})$/;

export async function listPage(db: D1Database, filter: Filter, cursor: string | null, limit = PAGE_SIZE): Promise<ImagePage> {
  const { where, binds } = filterSql(filter);
  const m = cursor ? CURSOR_RE.exec(cursor) : null;
  const pageWhere = [...where];
  const pageBinds = [...binds];
  if (m) {
    pageWhere.push("(created_at < ? OR (created_at = ? AND id < ?))");
    pageBinds.push(Number(m[1]), Number(m[1]), m[2]);
  }
  const clause = (w: string[]) => (w.length ? `WHERE ${w.join(" AND ")}` : "");
  const [rows, count] = await db.batch<ImageRow & { n?: number }>([
    db.prepare(`${SELECT} ${clause(pageWhere)} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...pageBinds, limit + 1),
    db.prepare(`SELECT COUNT(*) AS n FROM image ${clause(where)}`).bind(...binds),
  ]);
  const results = rows!.results.slice(0, limit);
  const more = rows!.results.length > limit;
  const last = results[results.length - 1];
  return {
    images: await hydrate(db, results),
    nextCursor: more && last ? `${last.created_at}:${last.id}` : null,
    total: (count!.results[0] as { n: number } | undefined)?.n ?? 0,
  };
}

export async function listTags(db: D1Database): Promise<TagDto[]> {
  const { results } = await db
    .prepare(
      "SELECT t.name, COUNT(it.image_id) AS count FROM tag t JOIN image_tag it ON it.tag_id = t.id GROUP BY t.id ORDER BY count DESC, t.name",
    )
    .all<TagDto>();
  return results;
}

export async function nameTaken(db: D1Database, name: string, exceptImageId = ""): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS x FROM image WHERE name = ?1 AND id != ?2 UNION SELECT 1 FROM image_alias WHERE name = ?1 AND image_id != ?2",
    )
    .bind(name, exceptImageId)
    .first();
  return row !== null;
}

export async function uniqueName(db: D1Database, wanted: string): Promise<string> {
  if (!(await nameTaken(db, wanted))) return wanted;
  const dot = wanted.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
  for (let i = 2; i < 50; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!(await nameTaken(db, candidate))) return candidate;
  }
  return `${stem}-${crypto.randomUUID().slice(0, 8)}${ext}`;
}

function tagStatements(db: D1Database, imageId: string, tags: string[]) {
  const stmts = [db.prepare("DELETE FROM image_tag WHERE image_id = ?").bind(imageId)];
  for (const t of tags) {
    stmts.push(
      db.prepare("INSERT OR IGNORE INTO tag (name) VALUES (?)").bind(t),
      db.prepare("INSERT OR IGNORE INTO image_tag (image_id, tag_id) SELECT ?, id FROM tag WHERE name = ?").bind(imageId, t),
    );
  }
  stmts.push(db.prepare("DELETE FROM tag WHERE id NOT IN (SELECT tag_id FROM image_tag)"));
  return stmts;
}

export async function insertImage(db: D1Database, row: ImageRow, tags: string[]): Promise<ImageDto> {
  await db.batch([
    db
      .prepare(`INSERT INTO image (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(row.id, row.name, row.original_name, row.key, row.content_type, row.size, row.width, row.height, row.created_at),
    ...tagStatements(db, row.id, tags),
  ]);
  return toDto(row, [...tags].sort(), []);
}

export async function setTags(db: D1Database, imageId: string, tags: string[]) {
  await db.batch(tagStatements(db, imageId, tags));
}

export async function rename(db: D1Database, imageId: string, name: string) {
  await db.prepare("UPDATE image SET name = ? WHERE id = ?").bind(name, imageId).run();
}

export async function addAlias(db: D1Database, imageId: string, name: string) {
  await db.prepare("INSERT INTO image_alias (name, image_id) VALUES (?, ?)").bind(name, imageId).run();
}

export async function removeAlias(db: D1Database, imageId: string, name: string) {
  await db.prepare("DELETE FROM image_alias WHERE name = ? AND image_id = ?").bind(name, imageId).run();
}

export async function deleteImage(db: D1Database, imageId: string) {
  await db.batch([
    db.prepare("DELETE FROM image WHERE id = ?").bind(imageId),
    db.prepare("DELETE FROM tag WHERE id NOT IN (SELECT tag_id FROM image_tag)"),
  ]);
}

export async function userExists(db: D1Database, email: string): Promise<boolean> {
  const row = await db.prepare('SELECT 1 AS x FROM "user" WHERE lower(email) = lower(?)').bind(email.trim()).first();
  return row !== null;
}

export async function listUsers(db: D1Database): Promise<UserDto[]> {
  const { results } = await db
    .prepare('SELECT id, email, name, "createdAt" AS createdAt FROM "user" ORDER BY "createdAt"')
    .all<UserDto>();
  return results;
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>();
  return row?.n ?? 0;
}

// Creates the user and, when a hash is given, a credential account better-auth can sign in with.
export function userInsert(db: D1Database, email: string, passwordHash?: string): D1PreparedStatement[] {
  const now = new Date().toISOString();
  const stmts = [
    db
      .prepare('INSERT OR IGNORE INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, ?, ?)')
      .bind(crypto.randomUUID(), email.split("@")[0], email, now, now),
  ];
  if (passwordHash) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
           SELECT ?, id, 'credential', id, ?, ?, ? FROM "user" u
           WHERE lower(u.email) = lower(?)
             AND NOT EXISTS (SELECT 1 FROM account a WHERE a."userId" = u.id AND a."providerId" = 'credential')`,
        )
        .bind(crypto.randomUUID(), passwordHash, now, now, email),
    );
  }
  return stmts;
}

export async function deleteUser(db: D1Database, id: string) {
  await db.prepare('DELETE FROM "user" WHERE id = ?').bind(id).run();
}

// ---- Doc shares ----

export type DocRow = {
  id: string;
  slug: string;
  owner_id: string;
  title: string;
  entry: string;
  version: string;
  size: number;
  file_count: number;
  created_at: number;
  updated_at: number;
};

export type DocFileRow = { doc_id: string; path: string; content_type: string; size: number; etag: string };

const DOC_COLS = "id, slug, owner_id, title, entry, version, size, file_count, created_at, updated_at";

export function docDto(origin: string, row: DocRow): DocDto {
  return {
    slug: row.slug,
    url: docUrl(origin, row.slug),
    title: row.title,
    entry: row.entry,
    size: row.size,
    fileCount: row.file_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listDocs(db: D1Database, ownerId: string): Promise<DocRow[]> {
  const { results } = await db
    .prepare(`SELECT ${DOC_COLS} FROM doc WHERE owner_id = ? ORDER BY updated_at DESC, id DESC`)
    .bind(ownerId)
    .all<DocRow>();
  return results;
}

export function findDocBySlug(db: D1Database, slug: string) {
  return db.prepare(`SELECT ${DOC_COLS} FROM doc WHERE slug = ?`).bind(slug).first<DocRow>();
}

export async function listDocFiles(db: D1Database, docId: string): Promise<DocFileRow[]> {
  const { results } = await db
    .prepare("SELECT doc_id, path, content_type, size, etag FROM doc_file WHERE doc_id = ? ORDER BY path")
    .bind(docId)
    .all<DocFileRow>();
  return results;
}

export function findDocFile(db: D1Database, docId: string, path: string) {
  return db
    .prepare("SELECT doc_id, path, content_type, size, etag FROM doc_file WHERE doc_id = ? AND path = ?")
    .bind(docId, path)
    .first<DocFileRow>();
}

function fileInserts(db: D1Database, docId: string, files: Omit<DocFileRow, "doc_id">[]) {
  return files.map((f) =>
    db
      .prepare("INSERT INTO doc_file (doc_id, path, content_type, size, etag) VALUES (?, ?, ?, ?, ?)")
      .bind(docId, f.path, f.content_type, f.size, f.etag),
  );
}

export async function insertDoc(db: D1Database, row: DocRow, files: Omit<DocFileRow, "doc_id">[]) {
  await db.batch([
    db
      .prepare(`INSERT INTO doc (${DOC_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(row.id, row.slug, row.owner_id, row.title, row.entry, row.version, row.size, row.file_count, row.created_at, row.updated_at),
    ...fileInserts(db, row.id, files),
  ]);
}

// Swaps a doc to a new version in one transaction. Returns false if someone else replaced it first.
export async function replaceDoc(
  db: D1Database,
  row: DocRow,
  previousVersion: string,
  files: Omit<DocFileRow, "doc_id">[],
): Promise<boolean> {
  const [update] = await db.batch([
    db
      .prepare("UPDATE doc SET title = ?, entry = ?, version = ?, size = ?, file_count = ?, updated_at = ? WHERE id = ? AND version = ?")
      .bind(row.title, row.entry, row.version, row.size, row.file_count, row.updated_at, row.id, previousVersion),
    // The file statements only apply if the update above matched (the doc now carries the new version).
    db
      .prepare("DELETE FROM doc_file WHERE doc_id = ? AND EXISTS (SELECT 1 FROM doc WHERE id = ? AND version = ?)")
      .bind(row.id, row.id, row.version),
    ...files.map((f) =>
      db
        .prepare(
          "INSERT INTO doc_file (doc_id, path, content_type, size, etag) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM doc WHERE id = ? AND version = ?)",
        )
        .bind(row.id, f.path, f.content_type, f.size, f.etag, row.id, row.version),
    ),
  ]);
  return (update?.meta.changes ?? 0) > 0;
}

export async function deleteDoc(db: D1Database, id: string) {
  await db.prepare("DELETE FROM doc WHERE id = ?").bind(id).run();
}

export async function docPrefixesForUser(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db.prepare("SELECT id, version FROM doc WHERE owner_id = ?").bind(userId).all<{ id: string; version: string }>();
  return results.map((r) => docPrefix(r.id, r.version));
}

export const docPrefix = (docId: string, version: string) => `d/${docId}/${version}/`;

// ---- API tokens ----

type TokenRow = { id: string; name: string; prefix: string; created_at: number; last_used_at: number | null };

const tokenDto = (r: TokenRow): ApiTokenDto => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
});

export async function listTokens(db: D1Database, userId: string): Promise<ApiTokenDto[]> {
  const { results } = await db
    .prepare("SELECT id, name, prefix, created_at, last_used_at FROM api_token WHERE user_id = ? ORDER BY created_at DESC")
    .bind(userId)
    .all<TokenRow>();
  return results.map(tokenDto);
}

export async function insertToken(db: D1Database, userId: string, row: TokenRow & { token_hash: string }) {
  await db
    .prepare("INSERT INTO api_token (id, user_id, name, token_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(row.id, userId, row.name, row.token_hash, row.prefix, row.created_at)
    .run();
  return tokenDto(row);
}

export async function deleteToken(db: D1Database, userId: string, id: string): Promise<boolean> {
  const res = await db.prepare("DELETE FROM api_token WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return res.meta.changes > 0;
}

export function findTokenOwner(db: D1Database, tokenHash: string) {
  return db
    .prepare('SELECT t.id AS tokenId, u.id AS userId, u.email FROM api_token t JOIN "user" u ON u.id = t.user_id WHERE t.token_hash = ?')
    .bind(tokenHash)
    .first<{ tokenId: string; userId: string; email: string }>();
}

export async function touchToken(db: D1Database, id: string) {
  await db.prepare("UPDATE api_token SET last_used_at = ? WHERE id = ?").bind(Date.now(), id).run();
}
