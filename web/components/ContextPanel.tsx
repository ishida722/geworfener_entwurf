import { useRef, useState, type DragEvent } from "react";
import {
  contextFileUrl,
  useDeleteContext,
  useOwnContexts,
  usePutContext,
  useUploadContextFile,
  type ContextOwner,
} from "../api";
import { detectContextKind } from "../../src/domain/contextKind";
import { Button, inputClass } from "./ui";

// サーバー側の上限(src/domain/contexts.ts の MAX_FILE_BYTES)と合わせる
const MAX_FILE_BYTES = 50 * 1024 * 1024;

type Item = {
  key: string;
  kind: "text" | "url" | "file";
  value: string;
  description: string;
  owner: ContextOwner;
  ownerId: string;
};

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");

// タスク・プロジェクトの Context。タスクでは所属プロジェクトの Context も読み取り専用で並べる
export function ContextPanel({
  owner,
  ownerId,
  projectId = null,
}: {
  owner: ContextOwner;
  ownerId: string;
  // タスクのときの所属プロジェクト。同じ key はタスク側が優先される
  projectId?: string | null;
}) {
  const own = useOwnContexts(owner, ownerId);
  const inherited = useOwnContexts("projects", owner === "tasks" ? projectId : null);
  const [adding, setAdding] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const ownItems: Item[] = (own.data ?? []).map((c) => ({ ...c, owner, ownerId }));
  const ownKeys = new Set(ownItems.map((c) => c.key));
  const inheritedItems: Item[] =
    owner === "tasks" && projectId
      ? (inherited.data ?? [])
          .filter((c) => !ownKeys.has(c.key))
          .map((c) => ({ ...c, owner: "projects", ownerId: projectId }))
      : [];

  const addFiles = (list: FileList | null) => {
    if (list && list.length > 0) setFiles((current) => [...current, ...Array.from(list)]);
  };

  return (
    <div
      className={`space-y-2 rounded-lg transition ${dragOver ? "bg-user-soft outline-2 outline-offset-4 outline-user outline-dashed" : ""}`}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragOver(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <div className="flex items-baseline justify-between">
        <h3 className="text-xs font-semibold tracking-wider text-muted uppercase">Context</h3>
        {!adding && (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            + テキスト / URL
          </Button>
        )}
      </div>

      {ownItems.length + inheritedItems.length === 0 && !adding && files.length === 0 && (
        <p className="text-xs text-muted">
          {owner === "tasks"
            ? "エージェントに渡す参照情報(リポジトリ、仕様など)はまだありません"
            : "このプロジェクトのタスクすべてから参照できる情報(リポジトリ、仕様など)はまだありません"}
        </p>
      )}

      <ul className="space-y-1.5">
        {ownItems.map((c) => (
          <ContextRow key={c.key} item={c} editable />
        ))}
        {inheritedItems.map((c) => (
          <ContextRow key={`p:${c.key}`} item={c} editable={false} />
        ))}
      </ul>

      {adding && (
        <TextForm owner={owner} ownerId={ownerId} existingKeys={ownKeys} onDone={() => setAdding(false)} />
      )}

      {files.length > 0 ? (
        <UploadForm
          owner={owner}
          ownerId={ownerId}
          files={files}
          existingKeys={ownKeys}
          onDone={() => setFiles([])}
          onAddMore={() => picker.current?.click()}
        />
      ) : (
        <button
          type="button"
          onClick={() => picker.current?.click()}
          className="w-full rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted hover:border-muted hover:text-ink"
        >
          ファイルをドロップ、またはクリックして選択
        </button>
      )}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function ContextRow({ item, editable }: { item: Item; editable: boolean }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const remove = useDeleteContext();
  const ref = { owner: item.owner, id: item.ownerId, key: item.key };

  if (editing) {
    return (
      <li>
        <TextForm owner={item.owner} ownerId={item.ownerId} initial={item} onDone={() => setEditing(false)} />
      </li>
    );
  }

  const fileName = item.kind === "file" ? item.value.split("/").pop() : null;
  const href = item.kind === "url" ? safeUrl(item.value) : null;
  return (
    <li className="rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <div className="flex items-start justify-between gap-2">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(!open)}>
          <span className="font-mono text-[13px]">{item.key}</span>
          <span className="ml-2 text-xs text-muted">
            {item.kind}
            {!editable && " ・ プロジェクト"}
          </span>
          {item.description && <p className="text-xs text-muted">{item.description}</p>}
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          {item.kind === "file" && (
            <>
              <a href={contextFileUrl(ref)} target="_blank" rel="noreferrer" className="rounded px-1.5 py-1 text-xs text-user hover:bg-sunken">
                開く
              </a>
              <a href={contextFileUrl(ref, true)} className="rounded px-1.5 py-1 text-xs text-muted hover:bg-sunken hover:text-ink">
                保存
              </a>
            </>
          )}
          {href && (
            <a href={href} target="_blank" rel="noreferrer" className="rounded px-1.5 py-1 text-xs text-user hover:bg-sunken">
              開く
            </a>
          )}
          {editable && item.kind !== "file" && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              編集
            </Button>
          )}
          {editable && (
            <Button
              size="sm"
              variant="danger"
              disabled={remove.isPending}
              onClick={() => confirm(`Context「${item.key}」を削除しますか?`) && remove.mutate(ref)}
            >
              削除
            </Button>
          )}
        </div>
      </div>
      {open && (
        <p className="mt-2 rounded bg-sunken px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">
          {href ? (
            <a href={href} target="_blank" rel="noreferrer" className="text-user hover:underline">
              {item.value}
            </a>
          ) : item.kind === "file" ? (
            fileName
          ) : (
            item.value
          )}
        </p>
      )}
    </li>
  );
}

// リンクにしてよい URL だけを返す(javascript: などは開かない)
function safeUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function TextForm({
  owner,
  ownerId,
  initial,
  existingKeys,
  onDone,
}: {
  owner: ContextOwner;
  ownerId: string;
  initial?: Item;
  existingKeys?: Set<string>;
  onDone: () => void;
}) {
  const put = usePutContext();
  const [key, setKey] = useState(initial?.key ?? "");
  const [value, setValue] = useState(initial?.value ?? "");
  // URL かテキストかは値から自動で判別する
  const kind = detectContextKind(value);
  const [description, setDescription] = useState(initial?.description ?? "");
  const overwrites = !initial && existingKeys?.has(key.trim());

  return (
    <form
      className="space-y-2 rounded-lg border border-line bg-sunken p-3"
      onSubmit={(e) => {
        e.preventDefault();
        put.mutate(
          { owner, id: ownerId, key: key.trim(), kind, value: kind === "url" ? value.trim() : value, description: description.trim() },
          { onSuccess: onDone },
        );
      }}
    >
      <input
        className={inputClass}
        placeholder="key(例: repo, spec)"
        value={key}
        disabled={!!initial}
        onChange={(e) => setKey(e.target.value)}
      />
      {overwrites && <p className="text-xs text-warn">同じ key の Context を置き換えます</p>}
      <textarea className={inputClass} rows={3} placeholder="内容 / URL" value={value} onChange={(e) => setValue(e.target.value)} />
      {value.trim() && (
        <p className="text-xs text-muted">{kind === "url" ? "URL として保存します(リンクで開けます)" : "テキストとして保存します"}</p>
      )}
      <input
        className={inputClass}
        placeholder="いつ必要か(任意。key で分かるなら空欄でよい)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>
          やめる
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!key.trim() || !value || put.isPending}>
          保存
        </Button>
      </div>
    </form>
  );
}

// ファイル名から key を作る。拡張子を除き、既存や他の行と重ならないよう番号を付ける
function keyFromName(name: string, taken: Set<string>): string {
  // macOS のファイル名は NFD(「ク」+ 濁点)のことがあるので NFC にそろえる
  const base = name.normalize("NFC").replace(/\.[^.]+$/, "").trim().replace(/\s+/g, "-") || "file";
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}-${i}`;
  taken.add(key);
  return key;
}

type Row = { file: File; key: string; description: string };

function UploadForm({
  owner,
  ownerId,
  files,
  existingKeys,
  onDone,
  onAddMore,
}: {
  owner: ContextOwner;
  ownerId: string;
  files: File[];
  existingKeys: Set<string>;
  onDone: () => void;
  onAddMore: () => void;
}) {
  const upload = useUploadContextFile();
  const [rows, setRows] = useState<Row[]>([]);
  const [uploading, setUploading] = useState(false);

  // 追加されたファイルの行を作る(既存の行の入力は保つ)
  if (rows.length !== files.length) {
    const taken = new Set([...existingKeys, ...rows.map((r) => r.key)]);
    setRows([
      ...rows,
      ...files.slice(rows.length).map((file) => ({ file, key: keyFromName(file.name, taken), description: "" })),
    ]);
  }

  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const tooLarge = (r: Row) => r.file.size > MAX_FILE_BYTES;
  const ready = rows.length > 0 && rows.every((r) => r.key.trim() && !tooLarge(r));

  const submit = async () => {
    setUploading(true);
    try {
      for (const r of rows) {
        await upload.mutateAsync({ owner, id: ownerId, key: r.key.trim(), file: r.file, description: r.description.trim() });
      }
      onDone();
    } finally {
      setUploading(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-line bg-sunken p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void submit();
      }}
    >
      {rows.map((r, i) => (
        <div key={i} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate font-medium">{r.file.name}</span>
            <span className={tooLarge(r) ? "text-danger" : "text-muted"}>
              {formatSize(r.file.size)}
              {tooLarge(r) && "(50MB を超えています)"}
            </span>
          </div>
          <input className={inputClass} placeholder="key" value={r.key} onChange={(e) => update(i, { key: e.target.value })} />
          {existingKeys.has(r.key.trim()) && <p className="text-xs text-warn">同じ key の Context を置き換えます</p>}
          <input
            className={inputClass}
            placeholder="いつ必要か(任意。key で分かるなら空欄でよい)"
            value={r.description}
            autoFocus={i === 0}
            onChange={(e) => update(i, { description: e.target.value })}
          />
        </div>
      ))}
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" onClick={onAddMore} disabled={uploading}>
          + ファイルを追加
        </Button>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={onDone} disabled={uploading}>
            やめる
          </Button>
          <Button size="sm" variant="primary" type="submit" disabled={!ready || uploading}>
            {uploading ? "アップロード中…" : "アップロード"}
          </Button>
        </div>
      </div>
    </form>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
