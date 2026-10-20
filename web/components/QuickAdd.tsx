import { useState } from "react";
import { useCreateTask } from "../api";
import { Button, inputClass } from "./ui";

// 思いついたことをすぐ inbox に入れる
export function QuickAdd() {
  const [title, setTitle] = useState("");
  const [added, setAdded] = useState(false);
  const create = useCreateTask();

  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        create.mutate(
          { title: title.trim() },
          {
            onSuccess: () => {
              setTitle("");
              setAdded(true);
              setTimeout(() => setAdded(false), 1500);
            },
          },
        );
      }}
    >
      <input
        className={`${inputClass} h-10`}
        placeholder={added ? "Inbox に入れました" : "思いついたことを Inbox へ"}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        enterKeyHint="done"
      />
      <Button type="submit" variant="primary" className="h-10" disabled={!title.trim() || create.isPending}>
        追加
      </Button>
    </form>
  );
}
