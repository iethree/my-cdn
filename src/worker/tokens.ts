import type { NewApiTokenDto } from "../shared/docs";
import * as db from "./db";
import { HttpError } from "./http";

const TOKEN_PREFIX = "mcdn_";
const TOKEN_RE = /^mcdn_[A-Za-z0-9]{32}$/;
const BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const MAX_TOKENS_PER_USER = 50;

function randomBase62(len: number): string {
  let out = "";
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      // 248 is the largest multiple of 62 below 256; rejecting the rest avoids bias.
      if (b < 248 && out.length < len) out += BASE62[b % 62];
    }
  }
  return out;
}

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createToken(env: Env, userId: string, rawName: unknown): Promise<NewApiTokenDto> {
  const name = typeof rawName === "string" ? rawName.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 60) : "";
  if (!name) throw new HttpError(400, "Give the token a name");
  if ((await db.listTokens(env.DB, userId)).length >= MAX_TOKENS_PER_USER) {
    throw new HttpError(400, `You can have at most ${MAX_TOKENS_PER_USER} tokens`);
  }
  const token = `${TOKEN_PREFIX}${randomBase62(32)}`;
  const dto = await db.insertToken(env.DB, userId, {
    id: crypto.randomUUID(),
    name,
    prefix: token.slice(0, 12),
    token_hash: await sha256Hex(token),
    created_at: Date.now(),
    last_used_at: null,
  });
  return { ...dto, token };
}

// Resolves "Authorization: Bearer <token>" to its user, or null if the token is unknown or revoked.
export async function authenticateToken(env: Env, ctx: ExecutionContext, token: string) {
  if (!TOKEN_RE.test(token)) return null;
  const owner = await db.findTokenOwner(env.DB, await sha256Hex(token));
  if (owner) ctx.waitUntil(db.touchToken(env.DB, owner.tokenId));
  return owner;
}

export function bearerToken(request: Request): string | null {
  return /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("Authorization") ?? "")?.[1] ?? null;
}
