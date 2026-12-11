import { useState } from "react";
import { useCreateProject, useProjects } from "../api";
import { Button, inputClass } from "./ui";

const NEW = "__new__";

// プロジェクト選択。「新しいプロジェクト」を選ぶとその場で作れる
export function ProjectPicker({
  value,
  onChange,
  allowEmpty = true,
}: {
  value: string | null;
  onChange: (projectId: string | null) => void;
  allowEmpty?: boolean;
}) {
  const { data: projects = [] } = useProjects();
  const create = useCreateProject();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [condition, setCondition] = useState("");

  const selectable = projects.filter(
    (p) => p.status === "active" || p.status === "paused" || p.status === "someday" || p.id === value,
  );

  if (creating) {
    return (
      <form
        className="space-y-2 rounded-md border border-line bg-sunken p-2"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            { name, completionCondition: condition },
            {
              onSuccess: (p) => {
                onChange(p.id);
                setCreating(false);
                setName("");
                setCondition("");
              },
            },
          );
        }}
      >
        <input className={inputClass} placeholder="プロジェクト名" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <input
          className={inputClass}
          placeholder="完了条件(何が満たされたら終わりか)"
          value={condition}
          onChange={(e) => setCondition(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>
            やめる
          </Button>
          <Button size="sm" variant="primary" type="submit" disabled={!name.trim() || !condition.trim() || create.isPending}>
            作成
          </Button>
        </div>
      </form>
    );
  }

  return (
    <select
      className={inputClass}
      value={value ?? ""}
      onChange={(e) => {
        if (e.target.value === NEW) setCreating(true);
        else onChange(e.target.value || null);
      }}
    >
      {allowEmpty && <option value="">プロジェクトを選ぶ…</option>}
      {selectable.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
          {p.status === "paused" ? "(一時停止中)" : p.status === "someday" ? "(いつか)" : ""}
        </option>
      ))}
      <option value={NEW}>+ 新しいプロジェクト…</option>
    </select>
  );
}
