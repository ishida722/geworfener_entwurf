import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../db/schema";

export type DB = DrizzleD1Database<typeof schema>;

export type DomainContext = {
  db: DB;
  // drizzle の batch に載らない生 SQL 用
  d1: D1Database;
  now: Date;
  // TIME_ZONE 基準の今日 (YYYY-MM-DD)
  today: string;
};

export function createDomainContext(
  d1: D1Database,
  timeZone: string,
  now: Date = new Date(),
): DomainContext {
  return { db: drizzle(d1, { schema }), d1, now, today: localDate(now, timeZone) };
}

export function localDate(now: Date, timeZone: string): string {
  // en-CA は YYYY-MM-DD 形式で出力される
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export const newId = () => crypto.randomUUID();
