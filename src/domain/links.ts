// コメント本文の URL をリンクとして扱うための純粋関数。画面とテストの両方から使う
//
// 安全のため、リンクにするのは http / https の URL だけにする(javascript: などは拾わない)。
// 文字列は分割するだけで HTML としては解釈しないので、描画側は React のエスケープに任せる

export type TextSegment = { type: "text"; text: string } | { type: "link"; text: string; href: string };

// 空白・括弧・引用符・山括弧・全角文字の手前で URL を切る
const URL_PATTERN = /https?:\/\/[^\s<>"'`()[\]{}　-ヿ一-鿿＀-￯]+/g;

// 文末の句読点や閉じ記号は URL に含めない(「PR: https://... .」など)
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

function toSafeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

// テキストを、通常の文字列とリンクの並びに分ける。連結すると元の文字列に戻る
export function linkify(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index;
    const raw = match[0].replace(TRAILING_PUNCTUATION, "");
    const href = raw ? toSafeHref(raw) : null;
    if (!href) continue;
    if (start > last) segments.push({ type: "text", text: text.slice(last, start) });
    segments.push({ type: "link", text: raw, href });
    last = start + raw.length;
  }
  if (last < text.length) segments.push({ type: "text", text: text.slice(last) });
  return segments;
}

export type PullRequestLink = { href: string; label: string };

// GitHub の PR の URL(https://github.com/<owner>/<repo>/pull/<番号>)
const PR_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/;

function toPullRequest(href: string): PullRequestLink | null {
  const url = new URL(href);
  if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
  const m = PR_PATH.exec(url.pathname);
  if (!m) return null;
  const [, owner, repo, number] = m;
  // /files や #discussion 付きでも、PR そのものへのリンクにまとめる
  return { href: `https://github.com/${owner}/${repo}/pull/${number}`, label: `${owner}/${repo}#${number}` };
}

// コメント群から PR の URL を集める。重複は除き、最初に出てきた順に並べる
export function extractPullRequests(bodies: string[]): PullRequestLink[] {
  const found = new Map<string, PullRequestLink>();
  for (const body of bodies) {
    for (const seg of linkify(body)) {
      if (seg.type !== "link") continue;
      const pr = toPullRequest(seg.href);
      if (pr && !found.has(pr.href)) found.set(pr.href, pr);
    }
  }
  return [...found.values()];
}
