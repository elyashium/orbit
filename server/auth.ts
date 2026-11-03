import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";

/**
 * Accounts. With SUPABASE_URL + keys set, every API call needs a Supabase session token
 * (Authorization: Bearer …); the user id scopes all data. Without them the app runs single-user
 * on this machine and everything belongs to "local".
 */

export const LOCAL_USER = "local";
export const authEnabled = () => !!(config.supabase.url && config.supabase.anonKey && config.supabase.serviceKey);

let admin: SupabaseClient | null = null;
/** Server-side client (service role). Never sent to the browser. */
export function supabaseAdmin(): SupabaseClient {
  admin ??= createClient(config.supabase.url, config.supabase.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return admin;
}

// Verified tokens are cached briefly so each API call doesn't round-trip to Supabase.
const verified = new Map<string, { userId: string; email?: string; until: number }>();

async function userFromToken(token: string) {
  const hit = verified.get(token);
  if (hit && hit.until > Date.now()) return hit;
  const { data, error } = await supabaseAdmin().auth.getUser(token);
  if (error || !data.user) return null;
  const entry = { userId: data.user.id, email: data.user.email, until: Date.now() + 5 * 60_000 };
  verified.set(token, entry);
  if (verified.size > 5000) for (const [k, v] of verified) if (v.until < Date.now()) verified.delete(k);
  return entry;
}

export interface AuthedLocals {
  userId: string;
  email?: string;
}
export const userOf = (res: Response) => (res.locals as AuthedLocals).userId;

/** Require a signed-in user (or attach the local user when accounts are off). */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  if (!authEnabled()) {
    res.locals.userId = LOCAL_USER;
    return next();
  }
  const header = req.headers.authorization ?? "";
  // <img> tags can't send headers, so image requests may carry the token as ?access_token=.
  const token = header.startsWith("Bearer ") ? header.slice(7) : req.method === "GET" ? String(req.query.access_token ?? "") : "";
  if (!token) return res.status(401).json({ error: "Sign in to continue." });
  const user = await userFromToken(token).catch(() => null);
  if (!user) return res.status(401).json({ error: "Your session expired. Sign in again." });
  res.locals.userId = user.userId;
  res.locals.email = user.email;
  next();
}
