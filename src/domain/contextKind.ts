// Context の値が URL かテキストかを判別する。DB に依存しないので、フロントエンドからも使う

// 前後の空白を除いて 1 行の http(s) URL なら url、それ以外は text
export function detectContextKind(value: string): "url" | "text" {
  const trimmed = value.trim();
  if (/\s/.test(trimmed)) return "text";
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? "url" : "text";
  } catch {
    return "text";
  }
}
