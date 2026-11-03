import { useRef, useState } from "react";
import type { Brand } from "../../shared/types";
import { api, type BrandSummary } from "../api";

const KEEP = /\.(md|markdown|txt|json|csv|jpe?g|png|webp|gif|svg)$/i;
const MAX_FILE = 15 * 1024 * 1024;
const BATCH_BYTES = 6 * 1024 * 1024;

type Picked = { path: string; file: File };

/** Read every file inside a dropped folder (drag and drop gives entries, not a flat list). */
async function filesFromDrop(items: DataTransferItemList): Promise<Picked[]> {
  const out: Picked[] = [];
  const walk = async (entry: any, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file: File = await new Promise((ok, fail) => entry.file(ok, fail));
      out.push({ path: prefix + file.name, file });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch: any[] = await new Promise((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) break;
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const item of Array.from(items)) {
    const entry = (item as any).webkitGetAsEntry?.();
    if (entry) await walk(entry, "");
  }
  return out;
}

const toBase64 = (f: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => fail(r.error);
    r.readAsDataURL(f);
  });

/**
 * Add a brand: upload its folder (documents, plus an image library with a metadata file), or in
 * single-user mode point at a folder on this machine. Orbit then reads it once.
 */
export function BrandSetup({ brands, current, localPath, onClose, onReady, onSwitch }: {
  brands: BrandSummary[];
  current?: Brand | null;
  localPath?: string;
  onClose: () => void;
  onReady: (b: Brand) => void;
  onSwitch: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [progress, setProgress] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [path, setPath] = useState(localPath ?? "");
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const accept = (list: Picked[]) => {
    const kept = list.filter((p) => KEEP.test(p.path) && p.file.size <= MAX_FILE && !p.path.split("/").some((s) => s.startsWith(".")));
    // Strip the shared top folder so paths look like "guidelines/voice.md".
    const top = kept[0]?.path.split("/")[0];
    const strip = top && kept.every((p) => p.path.startsWith(top + "/"));
    setPicked(kept.map((p) => ({ ...p, path: strip ? p.path.slice(top!.length + 1) : p.path })));
    if (!name && top) setName(top.replace(/[-_]+/g, " "));
  };

  const upload = async () => {
    setBusy(true);
    setError("");
    try {
      const brand = await api.createUploadBrand(name || "My brand");
      let batch: { path: string; data: string }[] = [];
      let bytes = 0, sent = 0;
      const flush = async () => {
        if (!batch.length) return;
        await api.uploadFiles(brand.id, batch);
        sent += batch.length;
        setProgress(`Uploading… ${sent} of ${picked.length} files`);
        batch = [];
        bytes = 0;
      };
      for (const p of picked) {
        batch.push({ path: p.path, data: await toBase64(p.file) });
        bytes += p.file.size;
        if (bytes > BATCH_BYTES) await flush();
      }
      await flush();
      setProgress("Reading your brand…");
      onReady(await api.compileBrand(brand.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const docs = picked.filter((p) => /\.(md|markdown|txt)$/i.test(p.path)).length;
  const images = picked.filter((p) => /\.(jpe?g|png|webp|gif|svg)$/i.test(p.path)).length;
  const meta = picked.some((p) => /\.(json|csv)$/i.test(p.path));

  return (
    <div className="drawer-backdrop center" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="row spread">
          <h3>Your brand</h3>
          <button className="btn" onClick={onClose}>Close</button>
        </div>

        {brands.length > 0 && (
          <div className="brand-list">
            {brands.map((b) => (
              <button key={b.id} className={`brand-row ${current?.id === b.id ? "on" : ""}`} onClick={() => (onSwitch(b.id), onClose())}>
                <b>{b.name}</b>
                <span className="muted small">{b.status === "ready" ? `${b.docCount} documents` : b.progress}</span>
              </button>
            ))}
          </div>
        )}

        <h4>Add a brand</h4>
        <p className="muted small">Upload the folder with your brand documents: guidelines, voice, playbooks, approved claims, legal notes, old campaigns (Markdown or text). Add an image library with a metadata file (JSON or CSV) if you have one. Orbit works out which documents win when they disagree.</p>
        <div
          className={`dropzone ${drag ? "on" : ""}`}
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void filesFromDrop(e.dataTransfer.items).then(accept);
          }}
          onClick={() => input.current?.click()}
        >
          {picked.length ? (
            <span><b>{docs} documents</b>, {images} images{meta ? ", image metadata" : ""} ready to upload</span>
          ) : (
            <span>Drop your brand folder here, or <u>choose a folder</u></span>
          )}
          <input
            ref={input}
            type="file"
            hidden
            multiple
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => accept(Array.from(e.target.files ?? []).map((file) => ({ path: (file as File & { webkitRelativePath: string }).webkitRelativePath || file.name, file })))}
          />
        </div>
        <div className="row">
          <input placeholder="Brand name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-orbit" disabled={busy || !docs} onClick={() => void upload()}>{busy ? "Working…" : "Upload and read"}</button>
        </div>
        {progress && <div className="muted small">{progress}</div>}

        {localPath !== undefined && (
          <details className="local-path">
            <summary className="muted small">Or read a folder on this machine</summary>
            <div className="row">
              <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\\path\\to\\brand-folder" />
              <button className="btn" disabled={busy || !path} onClick={() => void api.importBrand(path).then(onReady, (e) => setError(e.message))}>Read folder</button>
            </div>
          </details>
        )}
        {error && <div className="panel warn">{error}</div>}
      </div>
    </div>
  );
}
