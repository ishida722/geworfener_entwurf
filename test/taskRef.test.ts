import { describe, expect, it } from "vitest";
import { parseTaskRef, taskPath } from "../src/domain/taskRef";

const ID = "36eea235-4ca3-4a3b-9c20-ef7915a2d825";

describe("parseTaskRef", () => {
  it("ID はそのまま返す(前後の空白は除く)", () => {
    expect(parseTaskRef(ID)).toBe(ID);
    expect(parseTaskRef(`  ${ID}\n`)).toBe(ID);
  });

  it("パーマネント URL から ID を取り出す。ホストは問わない", () => {
    expect(parseTaskRef(`http://localhost:5173/#/tasks/${ID}`)).toBe(ID);
    expect(parseTaskRef(`https://mac.tail1234.ts.net/#/tasks/${ID}`)).toBe(ID);
    expect(parseTaskRef(`#/tasks/${ID}`)).toBe(ID);
    expect(parseTaskRef(`/tasks/${ID}`)).toBe(ID);
  });

  it("URL の後ろに付いたクエリや区切りは含めない", () => {
    expect(parseTaskRef(`http://localhost:5173/#/tasks/${ID}?x=1`)).toBe(ID);
    expect(parseTaskRef(`http://localhost:5173/#/tasks/${ID}/`)).toBe(ID);
  });

  it("taskPath で作ったパスから元の ID に戻せる", () => {
    expect(parseTaskRef(`http://localhost/#${taskPath(ID)}`)).toBe(ID);
  });
});
