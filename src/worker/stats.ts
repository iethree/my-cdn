import type { Stats } from "../shared/types";

const FREE_STORAGE_BYTES = 10 * 1024 ** 3;

export async function collectStats(env: Env): Promise<Stats> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM image) AS images,
            (SELECT COUNT(*) FROM doc) AS docs,
            (SELECT COALESCE(SUM(size), 0) FROM image) + (SELECT COALESCE(SUM(size), 0) FROM doc) AS bytes`,
  ).first<{ images: number; docs: number; bytes: number }>();
  return {
    storage: { bytes: row?.bytes ?? 0, objects: row?.images ?? 0, docs: row?.docs ?? 0, limitBytes: FREE_STORAGE_BYTES },
  };
}
