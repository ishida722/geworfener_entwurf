import { useEffect, useState } from "react";
import { taskPath } from "../src/domain/taskRef";

// ハッシュでの簡易ルーティング。#/inbox, #/projects/:id, #/tasks/:id など
export function useRoute(): string {
  const read = () => location.hash.replace(/^#/, "") || "/";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export const href = (path: string) => `#${path}`;

// replace のときは履歴を増やさずに今の項目を置き換える
export function navigate(path: string, { replace = false } = {}) {
  if (replace) location.replace(href(path));
  else location.hash = path;
}

// #/tasks/:id で開いているタスクの ID。タスクの詳細パネルの URL でなければ null
export function taskIdOf(route: string): string | null {
  const m = route.match(/^\/tasks\/([^/]+)$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

// タスクのパーマネント URL。開いているアドレス(localhost や Tailscale のアドレス)を使う
export const taskUrl = (id: string) => `${location.origin}/${href(taskPath(id))}`;
