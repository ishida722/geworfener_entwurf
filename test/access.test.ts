import { env } from "cloudflare:workers";
import { base64url, decodeJwt, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import { ACCESS_JWT_HEADER, DEFAULT_ACCESS_AUD, DEFAULT_ACCESS_TEAM_DOMAIN, setJwksFetcher } from "../src/auth/access";
import { makeAgent } from "./helpers";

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
