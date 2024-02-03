/**
 * Convert object properties from snake_case to camelCase.
 */
export function snakeToCamelCase<T extends object>(
  value: T,
): SnakeToCamelCase<T> {
  return transformKeys(value, (x) => {
    const camelized = x.replace(/[\-_\s]+(.)?/g, (_, c) => c.toUpperCase());
    return camelized.charAt(0).toLowerCase() + camelized.slice(1);
  });
}

/**
 * Convert object properties from camelCase to snake_case.
 */
export function camelToSnakeCase<T extends object>(
  value: T,
): CamelToSnakeCase<T> {
  return transformKeys(value, (x) =>
    x
      .split(/(?=[A-Z])/)
      .join('_')
      .toLowerCase(),
  );
}

/**
 *
 */
function transformKeys<T>(value: T, fn: (value: string) => string): any {
  if (
    value == null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'symbol' ||
    value instanceof Date ||
    value instanceof RegExp
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((x) => transformKeys(x, fn));
  }

  return Object.keys(value).reduce<any>((acc, item) => {
    acc[fn(item)] = transformKeys((value as any)[item], fn);
    return acc;
  }, {});
}

type _SnakeToCamelCase<S extends string> = S extends `${infer T}_${infer U}`
  ? `${T}${Capitalize<_SnakeToCamelCase<U>>}`
  : S;

export type SnakeToCamelCase<T> = T extends
  | boolean
  | number
  | null
  | undefined
  | Date
  | RegExp
  ? T
  : T extends [infer A, infer B]
    ? [SnakeToCamelCase<A>, SnakeToCamelCase<B>]
    : T extends [infer A, infer B, infer C]
      ? [SnakeToCamelCase<A>, SnakeToCamelCase<B>, SnakeToCamelCase<C>]
      : T extends [infer A, infer B, infer C, infer D]
        ? [
            SnakeToCamelCase<A>,
            SnakeToCamelCase<B>,
            SnakeToCamelCase<C>,
            SnakeToCamelCase<D>,
          ]
        : T extends Array<infer U>
          ? Array<SnakeToCamelCase<U>>
          : T extends Record<string, any>
            ? {
                [K in keyof T as _SnakeToCamelCase<
                  K & string
                >]: SnakeToCamelCase<T[K]>;
              }
            : T;

type _CamelToSnakeCase<S extends string> = S extends `${infer T}${infer U}`
  ? `${T extends Capitalize<T>
      ? '_'
      : ''}${Lowercase<T>}${_CamelToSnakeCase<U>}`
  : S;

export type CamelToSnakeCase<T> = T extends
  | boolean
  | number
  | null
  | undefined
  | Date
  | RegExp
  ? T
  : T extends [infer A, infer B]
    ? [CamelToSnakeCase<A>, CamelToSnakeCase<B>]
    : T extends [infer A, infer B, infer C]
      ? [CamelToSnakeCase<A>, CamelToSnakeCase<B>, CamelToSnakeCase<C>]
      : T extends [infer A, infer B, infer C, infer D]
        ? [
            CamelToSnakeCase<A>,
            CamelToSnakeCase<B>,
            CamelToSnakeCase<C>,
            CamelToSnakeCase<D>,
          ]
        : T extends Array<infer U>
          ? Array<CamelToSnakeCase<U>>
          : T extends Record<string, any>
            ? {
                [K in keyof T as _CamelToSnakeCase<
                  K & string
                >]: CamelToSnakeCase<T[K]>;
              }
            : T;
