export type DomainErrorCode =
  | "not_found"
  | "invalid_transition"
  | "forbidden"
  | "conflict"
  | "validation";

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

// D1 の制約違反を DomainError に変換する
export async function translateConstraintErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const message = errorMessage(e);
    if (/constraint failed/i.test(message)) {
      throw new DomainError("validation", `制約違反: ${message}`);
    }
    throw e;
  }
}

function errorMessage(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  // drizzle は D1 のエラーを cause に包む
  return e.cause instanceof Error ? `${e.message} ${e.cause.message}` : e.message;
}
