import { describe, expect, it } from "vitest";
import { extractPullRequests, linkify } from "../src/domain/links";

const join = (segs: ReturnType<typeof linkify>) => segs.map((s) => s.text).join("");

describe("linkify", () => {
  it("URL を含まない文字列はそのまま返す", () => {
    expect(linkify("PR はまだありません")).toEqual([{ type: "text", text: "PR はまだありません" }]);
    expect(linkify("")).toEqual([]);
  });

  it("文中の http/https の URL をリンクにし、前後の文字列を保つ", () => {
    const text = "PR: https://github.com/a/b/pull/12 を見てください\n補足 http://localhost:5173/#/tasks/x";
    const segs = linkify(text);
    expect(segs.filter((s) => s.type === "link").map((s) => s.text)).toEqual([
      "https://github.com/a/b/pull/12",
      "http://localhost:5173/#/tasks/x",
    ]);
    expect(join(segs)).toBe(text);
  });

  it("日本語や括弧・文末の句読点は URL に含めない", () => {
    const segs = linkify("(https://example.com/a)と https://example.com/b。https://example.com/c.");
    expect(segs.filter((s) => s.type === "link").map((s) => s.text)).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
    ]);
  });

  it("http/https 以外のスキームはリンクにしない", () => {
    for (const text of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x", "file:///etc/passwd"]) {
      expect(linkify(text).every((s) => s.type === "text")).toBe(true);
    }
  });

  it("HTML のタグや引用符は URL の外に残り、文字列として扱われる", () => {
    const text = '<a href="javascript:alert(1)">https://example.com/"onmouseover="x</a>';
    const segs = linkify(text);
    const links = segs.filter((s) => s.type === "link");
    expect(links).toEqual([{ type: "link", text: "https://example.com/", href: "https://example.com/" }]);
    expect(join(segs)).toBe(text);
  });
});

describe("extractPullRequests", () => {
  it("GitHub の PR の URL を集め、重複を除いて出てきた順に返す", () => {
    const prs = extractPullRequests([
      "PR を作りました: https://github.com/ishida722/repo/pull/3",
      "差分 https://github.com/ishida722/repo/pull/3/files と https://github.com/other/x/pull/10#discussion_r1",
      "Issue https://github.com/ishida722/repo/issues/4 は対象外",
    ]);
    expect(prs).toEqual([
      { href: "https://github.com/ishida722/repo/pull/3", label: "ishida722/repo#3" },
      { href: "https://github.com/other/x/pull/10", label: "other/x#10" },
    ]);
  });

  it("GitHub 以外のホストや http の URL は PR として扱わない", () => {
    expect(
      extractPullRequests(["https://github.com.evil.example/a/b/pull/1 http://github.com/a/b/pull/2 https://gitlab.com/a/b/pull/3"]),
    ).toEqual([]);
  });
});
