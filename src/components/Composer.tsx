import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useDictation } from "../voice";

/**
 * The message box used on the home screen and in campaigns: a pill with an attach menu, voice
 * input (Sarvam speech-to-text), and send. Attached files (PDF, Word, HTML, Markdown, text) are
 * read on the server and dropped into the box as text, so a brief can be uploaded as a file.
 */
export function Composer({ value, onChange, onSubmit, placeholder, disabled, busy, brandId, sttEnabled, extraMenu, autoFocus, tall }: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  placeholder: string;
  disabled?: boolean;
  busy?: boolean;
  brandId?: string;
  sttEnabled: boolean;
  extraMenu?: { label: string; onClick: () => void }[];
  autoFocus?: boolean;
  tall?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const dict = useDictation((t) => onChange(latest.current ? `${latest.current.trimEnd()} ${t}` : t), brandId);

  // Grow with the text, up to a limit (then scroll).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, tall ? 320 : 200)}px`;
  }, [value, tall]);
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    if (dict.error) setNote(dict.error);
  }, [dict.error]);

  const attach = async (f: File | undefined) => {
    if (!f) return;
    setNote(`Reading ${f.name}…`);
    try {
      const data = await new Promise<string>((ok, fail) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(",")[1] ?? "");
        r.onerror = () => fail(r.error);
        r.readAsDataURL(f);
      });
      const { text, warnings } = await api.extractText(f.name, data);
      onChange(latest.current ? `${latest.current.trimEnd()}\n\n${text}` : text);
      setNote(`Added ${f.name} (${text.length.toLocaleString()} characters). ${warnings?.length ? `${warnings[0]}. ` : ""}Edit it or send.`);
      box.current?.focus();
    } catch (e) {
      setNote((e as Error).message);
    }
  };

  const multi = value.includes("\n") || value.length > 80;
  return (
    <div className="composer-wrap">
      <div className={`composer-pill ${multi ? "tall" : ""} ${dict.state === "recording" ? "recording" : ""}`}>
        <div className="menu-wrap">
          <button className="pill-icon" title="Attach a brief or open more options" onClick={() => setMenu(!menu)} disabled={disabled && !extraMenu?.length}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          {menu && (
            <div className="menu up" onMouseLeave={() => setMenu(false)}>
              <button disabled={disabled} onClick={() => (setMenu(false), file.current?.click())}>Attach a brief (PDF, Word, text)</button>
              {extraMenu?.map((m) => <button key={m.label} onClick={() => (setMenu(false), m.onClick())}>{m.label}</button>)}
            </div>
          )}
          <input ref={file} type="file" hidden accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm" onChange={(e) => (void attach(e.target.files?.[0]), (e.target.value = ""))} />
        </div>
        <textarea
          ref={box}
          value={value}
          rows={1}
          placeholder={dict.state === "recording" ? "Listening… click the mic again when you're done" : dict.state === "transcribing" ? "Turning speech into text…" : placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!busy && value.trim()) onSubmit();
            }
          }}
        />
        {sttEnabled && dict.supported && (
          <button className={`pill-icon mic ${dict.state}`} title={dict.state === "recording" ? "Stop and transcribe" : "Dictate"} onClick={dict.toggle} disabled={disabled || dict.state === "transcribing"}>
            {dict.state === "transcribing" ? <span className="spinner dark" /> : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
            )}
          </button>
        )}
        <button className="send" title="Send" disabled={disabled || busy || !value.trim()} onClick={onSubmit}>
          {busy ? <span className="spinner" /> : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          )}
        </button>
      </div>
      {note && <div className="composer-note" onClick={() => setNote("")}>{note}</div>}
    </div>
  );
}
