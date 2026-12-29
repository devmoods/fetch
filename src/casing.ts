/**
 * Convert object properties from snake_case to camelCase.
 */
export function snakeToCamelCase<T>(value: T): SnakeToCamelCase<T> {
  return transformKeys(value, (x) => {
    const camelized = x.replace(/[-_\s]+(.)?/g, (_, c = '') => c.toUpperCase());
    return camelized.charAt(0).toLowerCase() + camelized.slice(1);
  }) as SnakeToCamelCase<T>;
}

/**
 * Convert object properties from camelCase to snake_case.
 */
export function camelToSnakeCase<T>(value: T): CamelToSnakeCase<T> {
  return transformKeys(value, (x) =>
    x
      .split(/(?=\p{Lu})/u)
      .join('_')
      .toLowerCase(),
  ) as CamelToSnakeCase<T>;
}

/**
 * Transform the keys of arrays and objects. Other values, like
 * `Date` and `Map`, are returned as is.
 */
function transformKeys(value: unknown, fn: (value: string) => string): unknown {
  if (Array.isArray(value)) {
    return value.map((x) => transformKeys(x, fn));
  }

  if (Object.prototype.toString.call(value) !== '[object Object]') {
    return value;
  }

  // `fromEntries` is safe for the key `__proto__`.
  return Object.fromEntries(
    Object.entries(value as object).map(([key, x]) => [
      fn(key),
      transformKeys(x, fn),
    ]),
  );
}

type Unchanged =
  | boolean
  | number
  | bigint
  | string
  | symbol
  | null
  | undefined
  | Date
  | RegExp
  | Map<unknown, unknown>
  | Set<unknown>
  | Blob
  | URL
  | ((...args: never[]) => unknown);

type _SnakeToPascalCase<S extends string> = S extends `${infer T}_${infer U}`
  ? `${_SnakeToPascalCase<T>}${_SnakeToPascalCase<U>}`
  : S extends `${infer T}-${infer U}`
    ? `${_SnakeToPascalCase<T>}${_SnakeToPascalCase<U>}`
    : S extends `${infer T} ${infer U}`
      ? `${_SnakeToPascalCase<T>}${_SnakeToPascalCase<U>}`
      : Capitalize<S>;

type _SnakeToCamelCase<S> = S extends string
  ? string extends S
    ? S
    : Uncapitalize<_SnakeToPascalCase<S>>
  : S extends number
    ? S
    : never;

export type SnakeToCamelCase<T> = T extends Unchanged
  ? T
  : T extends readonly unknown[]
    ? { [K in keyof T]: SnakeToCamelCase<T[K]> }
    : T extends object
      ? { [K in keyof T as _SnakeToCamelCase<K>]: SnakeToCamelCase<T[K]> }
      : T;

// Tail-recursive, so long keys do not hit the recursion limit. The rest (`S`) is
// kept at the end because it can be `string` for keys like `foo${string}`.
type _SplitUpperCase<
  S extends string,
  Acc extends string = '',
> = S extends `${infer T}${infer U}`
  ? _SplitUpperCase<
      U,
      `${Acc}${T extends Lowercase<T> ? T : `_${Lowercase<T>}`}`
    >
  : `${Acc}${S}`;

type _CamelToSnakeCase<S> = S extends string
  ? string extends S
    ? S
    : _SplitUpperCase<Uncapitalize<S>>
  : S extends number
    ? S
    : never;

export type CamelToSnakeCase<T> = T extends Unchanged
  ? T
  : T extends readonly unknown[]
    ? { [K in keyof T]: CamelToSnakeCase<T[K]> }
    : T extends object
      ? { [K in keyof T as _CamelToSnakeCase<K>]: CamelToSnakeCase<T[K]> }
      : T;
