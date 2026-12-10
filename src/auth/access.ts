import {
  createLocalJWKSet,
  errors,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";

// Cloudflare Access がオリジンに付ける JWT を検証し、Access を通った人間のリクエストかを判定する

export const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";
export const DEFAULT_ACCESS_TEAM_DOMAIN = "square-bread-17d0.cloudflareaccess.com";
export const DEFAULT_ACCESS_AUD = "a35b511737259b7e7dbe86195d277ac388b5de10c0e81c0d39d2b6d4e68791d4";

export type AccessConfig = { teamDomain: string; aud: string };

export function accessConfig(env: { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }): AccessConfig {
  return {
    teamDomain: env.ACCESS_TEAM_DOMAIN || DEFAULT_ACCESS_TEAM_DOMAIN,
    aud: env.ACCESS_AUD || DEFAULT_ACCESS_AUD,
  };
}

export type JwksFetcher = (url: string) => Promise<JSONWebKeySet>;

const defaultFetcher: JwksFetcher = async (url) => {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`JWKS の取得に失敗しました: ${res.status}`);
  return (await res.json()) as JSONWebKeySet;
};

let fetcher: JwksFetcher = defaultFetcher;

// テストで JWKS の取得を差し替える。引数なしで既定に戻す。キャッシュも消す
export function setJwksFetcher(f?: JwksFetcher): void {
  fetcher = f ?? defaultFetcher;
  cache.clear();
}

const JWKS_TTL_MS = 10 * 60 * 1000;
// 未知の kid による再取得の最小間隔(不正な kid を大量に送られても JWKS を叩き続けないため)
const REFETCH_COOLDOWN_MS = 30 * 1000;

type CacheEntry = { getKey: JWTVerifyGetKey; fetchedAt: number };
const cache = new Map<string, CacheEntry>();

async function refresh(url: string): Promise<CacheEntry> {
  const entry = { getKey: createLocalJWKSet(await fetcher(url)), fetchedAt: Date.now() };
  cache.set(url, entry);
  return entry;
}

// JWKS をキャッシュから引き、ヘッダの kid に一致する鍵がなければ再取得する
function keyResolver(url: string): JWTVerifyGetKey {
  return async (header, token) => {
    let entry = cache.get(url);
    if (!entry || Date.now() - entry.fetchedAt > JWKS_TTL_MS) entry = await refresh(url);
    try {
      return await entry.getKey(header, token);
    } catch (e) {
      if (!(e instanceof errors.JWKSNoMatchingKey)) throw e;
      if (Date.now() - entry.fetchedAt < REFETCH_COOLDOWN_MS) throw e;
      return (await refresh(url)).getKey(header, token);
    }
  };
}

// 署名(RS256)・aud・iss・exp・nbf を検証する。不正なら例外を投げる。
// service token の JWT は email/sub を持たないため、それらは必須にしない
export async function verifyAccessJwt(token: string, config: AccessConfig): Promise<JWTPayload> {
  const issuer = `https://${config.teamDomain}`;
  const { payload } = await jwtVerify(token, keyResolver(`${issuer}/cdn-cgi/access/certs`), {
    algorithms: ["RS256"],
    issuer,
    audience: config.aud,
  });
  return payload;
}

// JWT から利用者を表す文字列を取り出す。人間のログイン(Managed OAuth を含む)は email、
// service token は common_name(Client ID)を持つ。どちらもなければ sub
export function accessSubject(payload: JWTPayload): string | undefined {
  for (const key of ["email", "common_name", "sub"] as const) {
    const v = payload[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return undefined;
}
