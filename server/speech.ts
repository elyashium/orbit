import { config } from "./config.js";
import type { Brand } from "../shared/types.js";

/**
 * Speech to text for the mic button, via Sarvam. The browser records a short clip (WebM/Opus)
 * and posts it here; the key never leaves the server. The brand's own names are sent as key
 * terms so "Quenchline" doesn't come back as "quench line".
 */
export const sttEnabled = () => !!config.sarvamKey;

/**
 * Brand names and bold terms from the brand brief. Sarvam takes a JSON array of strings and
 * rejects any item containing a comma or semicolon, so "Acme, Inc." is split into its parts.
 */
export function keyTerms(brand?: Brand | null): string[] {
  if (!brand?.kernel) return [];
  const k = brand.kernel;
  const bold = [...k.brief.matchAll(/\*\*([^*]{2,40})\*\*/g)].map((m) => m[1]);
  const parts = [k.brandName, ...bold].flatMap((t) => (t ?? "").split(/[,;]/)).map((t) => t.replace(/\s+/g, " ").trim());
  return [...new Set(parts)].filter((t) => t.length >= 2 && t.length <= 40).slice(0, 50);
}

async function callSarvam(audio: Buffer, mime: string, terms: string[]) {
  const form = new FormData();
  const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : mime.includes("wav") ? "wav" : "webm";
  // Sarvam accepts "audio/webm" but not "audio/webm;codecs=opus": drop the codec parameter.
  const type = (mime || "audio/webm").split(";")[0].trim();
  form.append("file", new Blob([new Uint8Array(audio)], { type }), `speech.${ext}`);
  form.append("model", "saaras:v4");
  form.append("language_code", "unknown"); // auto-detect: people may dictate in English or an Indian language
  if (terms.length) form.append("keyterms", JSON.stringify(terms));
  const res = await fetch("https://api.sarvam.ai/speech-to-text", { method: "POST", headers: { "api-subscription-key": config.sarvamKey }, body: form });
  const json = (await res.json().catch(() => ({}))) as { transcript?: string; language_code?: string; error?: { message?: string }; message?: string };
  return { res, json, message: json.error?.message ?? json.message ?? res.statusText };
}

export async function transcribe(audio: Buffer, mime: string, brand?: Brand | null): Promise<{ text: string; language: string | null }> {
  if (!config.sarvamKey) throw Object.assign(new Error("Voice input isn't set up (add SARVAM_API_KEY)."), { status: 400 });
  if (audio.length > 8 * 1024 * 1024) throw Object.assign(new Error("That recording is too long. Keep it under 30 seconds."), { status: 400 });
  const terms = keyTerms(brand);
  let out = await callSarvam(audio, mime, terms);
  // Key terms only improve spelling. If the service rejects them, transcribe without them.
  if (out.res.status === 400 && terms.length && /keyterm/i.test(out.message)) {
    console.warn(`Speech: key terms rejected (${out.message}); retrying without them.`);
    out = await callSarvam(audio, mime, []);
  }
  if (!out.res.ok) throw Object.assign(new Error(`Speech service: ${out.message}`), { status: 502 });
  return { text: (out.json.transcript ?? "").trim(), language: out.json.language_code ?? null };
}
