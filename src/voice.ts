import { useRef, useState } from "react";
import { api } from "./api";

/**
 * Mic button: record a short clip in the browser and transcribe it on the server (Sarvam).
 * Click to start, click again to stop; recording also stops by itself after 30 seconds.
 */
export function useDictation(onText: (text: string) => void, brandId?: string) {
  const [state, setState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [error, setError] = useState("");
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<number>();

  const start = async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        window.clearTimeout(timer.current);
        const blob = new Blob(chunks, { type: r.mimeType || "audio/webm" });
        if (blob.size < 2000) return setState("idle"); // a click, not speech
        setState("transcribing");
        try {
          const b64 = await new Promise<string>((ok, fail) => {
            const fr = new FileReader();
            fr.onload = () => ok(String(fr.result).split(",")[1] ?? "");
            fr.onerror = () => fail(fr.error);
            fr.readAsDataURL(blob);
          });
          const { text } = await api.stt(b64, blob.type, brandId);
          if (text) onText(text);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setState("idle");
        }
      };
      r.start();
      rec.current = r;
      setState("recording");
      timer.current = window.setTimeout(() => r.state === "recording" && r.stop(), 30_000);
    } catch (e) {
      setError((e as Error).name === "NotAllowedError" ? "Allow microphone access to dictate." : (e as Error).message);
      setState("idle");
    }
  };
  const stop = () => rec.current?.state === "recording" && rec.current.stop();
  const toggle = () => (state === "recording" ? stop() : state === "idle" ? void start() : undefined);
  return { state, error, toggle, supported: typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices };
}
