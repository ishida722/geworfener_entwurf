import { extractPullRequests, linkify } from "../../src/domain/links";

// 外部リンクは新しいタブで開き、開いた先から元のページを操作されないようにする
const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;

// コメント本文。http/https の URL だけをリンクにし、それ以外は文字列のまま描画する(React がエスケープする)
export function LinkifiedText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <p className={`whitespace-pre-wrap break-words ${className}`}>
      {linkify(text).map((seg, i) =>
        seg.type === "link" ? (
          <a key={i} href={seg.href} {...EXTERNAL} className="break-all text-user underline hover:opacity-80">
            {seg.text}
          </a>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </p>
  );
}

// コメントに出てきた PR へのリンクを、本文とは別に目立つ形で並べる
export function PullRequestLinks({ bodies }: { bodies: string[] }) {
  const prs = extractPullRequests(bodies);
  if (prs.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold tracking-wider text-muted uppercase">レビュー対象</span>
      {prs.map((pr) => (
        <a
          key={pr.href}
          href={pr.href}
          {...EXTERNAL}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-user bg-user-soft px-2.5 text-xs font-medium text-user hover:opacity-80"
        >
          PR {pr.label} ↗
        </a>
      ))}
    </div>
  );
}
