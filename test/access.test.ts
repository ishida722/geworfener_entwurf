import { env } from "cloudflare:workers";
import { base64url, decodeJwt, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import { ACCESS_JWT_HEADER, DEFAULT_ACCESS_AUD, DEFAULT_ACCESS_TEAM_DOMAIN, setJwksFetcher } from "../src/auth/access";
import { USER } from "../src/domain/actor";
import { listAgents } from "../src/domain/agents";
import { createTask } from "../src/domain/tasks";
import { transitionTask } from "../src/domain/transitions";
import { makeAgent, makeCtx, makeProject } from "./helpers";

const ISS = `https://${DEFAULT_ACCESS_TEAM_DOMAIN}`;
const CERTS_URL = `${ISS}/cdn-cgi/access/certs`;
const prodEnv = { ...env, DEV_USER_AUTH: "false" };

let privateKey: CryptoKey;
let otherPrivateKey: CryptoKey;
let publicJwk: JWK;
let fetchedUrls: string[] = [];

beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  privateKey = kp.privateKey;
  publicJwk = { ...(await exportJWK(kp.publicKey)), kid: "test-kid", alg: "RS256", use: "sig" };
  otherPrivateKey = (await generateKeyPair("RS256")).privateKey;
});

beforeEach(() => {
  fetchedUrls = [];
  setJwksFetcher(async (url) => {
    fetchedUrls.push(url);
    return { keys: [publicJwk] };
  });
});

afterAll(() => setJwksFetcher());

type SignOpts = { aud?: string; iss?: string; exp?: number | string; nbf?: number | string; key?: CryptoKey; kid?: string };

function sign(opts: SignOpts = {}, claims: Record<string, unknown> = { email: "me@example.com", sub: "user-1" }) {
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? "test-kid" })
    .setIssuedAt()
    .setIssuer(opts.iss ?? ISS)
    .setAudience(opts.aud ?? DEFAULT_ACCESS_AUD)
    .setExpirationTime(opts.exp ?? "5m");
  if (opts.nbf !== undefined) jwt.setNotBefore(opts.nbf);
  return jwt.sign(opts.key ?? privateKey);
}

function get(path: string, headers: Record<string, string>, e: Record<string, unknown> = prodEnv) {
  return app.request(`/api${path}`, { headers }, e);
}

// /views/board は人間のみ。USER と判定されたかを確認できる
const USER_ONLY = "/views/board";

describe("Cloudflare Access の JWT 認証", () => {
  it("正しく署名された JWT なら人間として通る", async () => {
    const res = await get(USER_ONLY, { [ACCESS_JWT_HEADER]: await sign() });
    expect(res.status).toBe(200);
    expect(fetchedUrls).toEqual([CERTS_URL]);
  });

  it("service token の JWT(sub 空・email なし)でも通る", async () => {
    const token = await sign({}, { sub: "", common_name: "abc.access" });
    const res = await get(USER_ONLY, { [ACCESS_JWT_HEADER]: token });
    expect(res.status).toBe(200);
  });

  it("aud が配列で期待値を含めば通る", async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(ISS)
      .setAudience(["other", DEFAULT_ACCESS_AUD])
      .setExpirationTime("5m")
      .sign(privateKey);
    expect((await get(USER_ONLY, { [ACCESS_JWT_HEADER]: token })).status).toBe(200);
  });

  it("JWKS はキャッシュされ、未知の kid のときだけ再取得する", async () => {
    await get(USER_ONLY, { [ACCESS_JWT_HEADER]: await sign() });
    await get(USER_ONLY, { [ACCESS_JWT_HEADER]: await sign() });
    expect(fetchedUrls).toHaveLength(1);
  });

  it("ACCESS_TEAM_DOMAIN / ACCESS_AUD で上書きできる", async () => {
    const e = { ...prodEnv, ACCESS_TEAM_DOMAIN: "other.cloudflareaccess.com", ACCESS_AUD: "custom-aud" };
    const ok = await sign({ iss: "https://other.cloudflareaccess.com", aud: "custom-aud" });
    expect((await get(USER_ONLY, { [ACCESS_JWT_HEADER]: ok }, e)).status).toBe(200);
    expect(fetchedUrls).toEqual(["https://other.cloudflareaccess.com/cdn-cgi/access/certs"]);
    // 既定値の JWT は上書き後の設定では通らない
    expect((await get(USER_ONLY, { [ACCESS_JWT_HEADER]: await sign() }, e)).status).toBe(401);
  });

  describe("不正な JWT は 401(DEV_USER_AUTH があってもフォールバックしない)", () => {
    const devEnv = { ...env, DEV_USER_AUTH: "true" };
    const cases: [string, () => Promise<string>][] = [
      ["改ざん", async () => {
        const token = await sign();
        const [h, , s] = token.split(".");
        const forged = base64url.encode(JSON.stringify({ ...decodeJwt(token), email: "evil@example.com" }));
        return `${h}.${forged}.${s}`;
      }],
      ["別の鍵で署名", () => sign({ key: otherPrivateKey })],
      ["期限切れ", () => sign({ exp: Math.floor(Date.now() / 1000) - 60 })],
      ["nbf が未来", () => sign({ nbf: Math.floor(Date.now() / 1000) + 600 })],
      ["aud 不一致", () => sign({ aud: "wrong-aud" })],
      ["iss 不一致", () => sign({ iss: "https://evil.cloudflareaccess.com" })],
      ["未知の kid", () => sign({ kid: "unknown" })],
      ["JWT でない文字列", async () => "not-a-jwt"],
    ];

    for (const [name, make] of cases) {
      it(name, async () => {
        const token = await make();
        expect((await get(USER_ONLY, { [ACCESS_JWT_HEADER]: token })).status).toBe(401);
        expect((await get(USER_ONLY, { [ACCESS_JWT_HEADER]: token }, devEnv)).status).toBe(401);
      });
    }

    it("不正な JWT が付いていても Bearer があればエージェントとして通る", async () => {
      const agent = await makeAgent();
      const res = await app.request(
        "/api/agent/claim",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${agent.token}`, [ACCESS_JWT_HEADER]: await sign({ aud: "wrong" }) },
        },
        prodEnv,
      );
      expect(res.status).not.toBe(401);
      expect(res.status).not.toBe(403);
    });
  });

  it("Bearer は Access の JWT より優先される(人間専用 API は 403)", async () => {
    const agent = await makeAgent();
    const res = await get(USER_ONLY, { Authorization: `Bearer ${agent.token}`, [ACCESS_JWT_HEADER]: await sign() });
    expect(res.status).toBe(403);
  });

  it("ヘッダが無ければ DEV_USER_AUTH=true のときだけ人間として通る", async () => {
    expect((await get(USER_ONLY, {}, { ...env, DEV_USER_AUTH: "true" })).status).toBe(200);
    expect((await get(USER_ONLY, {}, prodEnv)).status).toBe(401);
    expect(fetchedUrls).toEqual([]);
  });
});

// Managed OAuth: Access の OAuth を通った MCP クライアントのリクエストは、オリジンには
// ブラウザのログインと同じく Cf-Access-Jwt-Assertion 付きで届く。MCP ではエージェントとして扱う
describe("MCP の Access 認証(Managed OAuth)", () => {
  // MCP の tools/call を直接送る(ステートレスなので initialize は不要)
  async function mcpCall(headers: Record<string, string>, name: string, args: Record<string, unknown> = {}) {
    const res = await app.request(
      "/mcp",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      },
      prodEnv,
    );
    return res;
  }

  const textOf = async (res: Response) => {
    const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    return { text: body.result.content[0]!.text, isError: body.result.isError ?? false };
  };

  it("JWT だけで来たリクエストはエージェントとして通り、利用者ごとに 1 体だけ自動登録される", async () => {
    const jwt = await sign();
    const first = await mcpCall({ [ACCESS_JWT_HEADER]: jwt }, "list_standby");
    expect(first.status).toBe(200);
    // エージェント専用のツールが使える(人間と判定されると forbidden になる)
    expect(await textOf(first)).toEqual({ text: "[]", isError: false });

    await mcpCall({ [ACCESS_JWT_HEADER]: await sign() }, "list_standby");
    const agents = await listAgents(makeCtx());
    expect(agents).toEqual([expect.objectContaining({ name: "me@example.com (Access)", accessSubject: "me@example.com" })]);

    // 別の利用者は別のエージェント
    await mcpCall({ [ACCESS_JWT_HEADER]: await sign({}, { email: "other@example.com", sub: "u2" }) }, "list_standby");
    expect(await listAgents(makeCtx())).toHaveLength(2);
  });

  it("自動登録したエージェントで claim からレビューまで通る", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "x", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "standby");
    const headers = { [ACCESS_JWT_HEADER]: await sign() };

    const claimed = await textOf(await mcpCall(headers, "claim_task", { taskId: t.id }));
    expect(JSON.parse(claimed.text)).toMatchObject({ status: "doing" });
    const submitted = await textOf(await mcpCall(headers, "submit_for_review", { taskId: t.id, comment: "済" }));
    expect(JSON.parse(submitted.text)).toMatchObject({ status: "in_review" });
  });

  it("Authorization に Access のアクセストークンが残っていても、JWT で認証する", async () => {
    const res = await mcpCall(
      { Authorization: "Bearer oauth:opaque-token", [ACCESS_JWT_HEADER]: await sign() },
      "list_standby",
    );
    expect(res.status).toBe(200);
    expect((await textOf(res)).isError).toBe(false);
  });

  it("service token の JWT は common_name で識別する", async () => {
    await mcpCall({ [ACCESS_JWT_HEADER]: await sign({}, { sub: "", common_name: "abc.access" }) }, "list_standby");
    expect(await listAgents(makeCtx())).toEqual([expect.objectContaining({ accessSubject: "abc.access" })]);
  });

  it("登録済みの Bearer トークンは今までどおり使え、JWT より優先される", async () => {
    const agent = await makeAgent();
    const res = await mcpCall({ Authorization: `Bearer ${agent.token}`, [ACCESS_JWT_HEADER]: await sign() }, "list_standby");
    expect(res.status).toBe(200);
    expect((await listAgents(makeCtx())).map((a) => a.id)).toEqual([agent.id]);
  });

  it("不正な JWT・未登録の Bearer だけ・利用者のない JWT は 401", async () => {
    expect((await mcpCall({ [ACCESS_JWT_HEADER]: await sign({ aud: "wrong" }) }, "list_standby")).status).toBe(401);
    expect((await mcpCall({ Authorization: "Bearer unknown" }, "list_standby")).status).toBe(401);
    expect((await mcpCall({ [ACCESS_JWT_HEADER]: await sign({}, { sub: "" }) }, "list_standby")).status).toBe(401);
  });

  it("REST では、未登録の Bearer に有効な JWT が付いていても 401(人間に格上げしない)", async () => {
    const res = await get(USER_ONLY, { Authorization: "Bearer unknown", [ACCESS_JWT_HEADER]: await sign() });
    expect(res.status).toBe(401);
  });
});
