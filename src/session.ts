import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The signed-in session (Supabase), or none when the server runs without accounts.
 * The API client reads the current access token from here for every request.
 */
let client: SupabaseClient | null = null;
let session: Session | null = null;

export function initSupabase(url: string, anonKey: string) {
  if (client) return client;
  client = createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  client.auth.onAuthStateChange((_e, s) => (session = s));
  return client;
}

export const supabase = () => client;
export const accessToken = () => session?.access_token ?? null;

export async function currentSession() {
  if (!client) return null;
  const { data } = await client.auth.getSession();
  session = data.session;
  return session;
}

export async function signOut() {
  await client?.auth.signOut();
  session = null;
}
