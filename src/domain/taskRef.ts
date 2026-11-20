// タスクのパーマネント URL(<origin>/#/tasks/<ID>)のパス部分
export const taskPath = (id: string) => `/tasks/${encodeURIComponent(id)}`;

// タスク ID かパーマネント URL を受け取り、タスク ID を返す。
// URL のホスト部分(localhost や Tailscale のアドレス)は問わず、/tasks/ の後ろだけを使う
export function parseTaskRef(input: string): string {
  const s = input.trim();
  const m = s.match(/\/tasks\/([^/?#\s]+)/);
  if (!m) return s;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}
