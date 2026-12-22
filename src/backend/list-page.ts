import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";

export class ListCursorInvalid extends Schema.TaggedError<ListCursorInvalid>()("ListCursorInvalid", {}) {}

export interface ListCursor {
  generation: string;
  offset: number;
}

export interface ListPageOptions<T> {
  scope: string;
  state: string;
  cursor: ListCursor | null;
  limit: number;
  maxBytes?: number;
  key(item: T): string;
}

export interface ListPage<T> {
  items: T[];
  nextCursor: string | null;
  restarted: boolean;
}

export function listScope(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 32);
}

export function readListCursor(
  cursor: string | undefined,
  scope: string,
): Effect.Effect<ListCursor | null, ListCursorInvalid> {
  if (cursor === undefined) return Effect.succeed(null);
  const [cursorScope, generation, offset, ...rest] = cursor.split(".");
  if (cursorScope !== scope || !generation || !offset || rest.length > 0 || !/^\d{1,9}$/u.test(offset))
    return Effect.fail(new ListCursorInvalid());
  return Effect.succeed({ generation, offset: Number(offset) });
}

export function listPage<T>(items: readonly T[], options: ListPageOptions<T>): ListPage<T> {
  const { scope, state, cursor, limit, maxBytes = Number.POSITIVE_INFINITY, key } = options;
  const generation = listScope([state, ...items.map(key)]);
  const restarted = cursor !== null && cursor.generation !== generation;
  const start = cursor === null || restarted ? 0 : cursor.offset;
  const page: T[] = [];
  let bytes = 0;
  for (const item of items.slice(start, start + limit)) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (page.length > 0 && bytes > maxBytes) break;
    page.push(item);
  }
  const end = start + page.length;
  return {
    items: page,
    nextCursor: end < items.length ? `${scope}.${generation}.${end}` : null,
    restarted,
  };
}
