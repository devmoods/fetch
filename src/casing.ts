/**
 * Convert object properties from snake_case to camelCase.
 */
export function snakeToCamelCase<T extends object>(
  value: T
): ObjectSnakeToCamelCase<T> {
  return transformKeys(value, x => {
    const camelized = x.replace(/[\-_\s]+(.)?/g, (_, c) => c.toUpperCase());
    return camelized.charAt(0).toLowerCase() + camelized.slice(1);
  });
}

/**
 * Convert object properties from camelCase to snake_case.
 */
export function camelToSnakeCase<T extends object>(
  value: T
): ObjectCamelToSnakeCase<T> {
  return transformKeys(value, x =>
    x
      .split(/(?=[A-Z])/)
      .join('_')
      .toLowerCase()
  );
}

/**
 *
 */
function transformKeys<T>(value: T, fn: (value: string) => string): any {
  if (
    typeof value === 'number' ||
    typeof value === 'string' ||
    value instanceof Date ||
    value instanceof RegExp
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(x => transformKeys(x, fn));
  }

  return Object.keys(value).reduce<any>((acc, item) => {
    acc[fn(item)] = transformKeys((value as any)[item], fn);
    return acc;
  }, {});
}

export type SnakeToCamelCase<S extends string | number | symbol> =
  S extends `${infer T}_${infer U}`
    ? `${T}${Capitalize<SnakeToCamelCase<U>>}`
    : S;

export type ObjectSnakeToCamelCase<T extends object | undefined | null> =
  T extends undefined
    ? undefined
    : T extends null
    ? null
    : T extends Date
    ? Date
    : T extends RegExp
    ? RegExp
    : T extends [...infer U]
    ? U extends object
      ? [...U] // TODO: [...ObjectSnakeToCamelCase<U>]
      : [...U]
    : T extends Array<infer U>
    ? U extends object
      ? Array<ObjectSnakeToCamelCase<U>>
      : Array<U>
    : {
        [K in keyof T as SnakeToCamelCase<K>]: T[K] extends [...infer U]
          ? U extends object
            ? [...ObjectSnakeToCamelCase<U>]
            : [...U]
          : T[K] extends Array<infer U> | undefined | null
          ? U extends object
            ? Array<ObjectSnakeToCamelCase<U>>
            : Array<U>
          : T[K] extends object
          ? ObjectSnakeToCamelCase<T[K]>
          : T[K];
      };

export type CamelToSnakeCase<S extends string | number | symbol> =
  S extends `${infer T}${infer U}`
    ? `${T extends Capitalize<T>
        ? '_'
        : ''}${Lowercase<T>}${CamelToSnakeCase<U>}`
    : S;

export type ObjectCamelToSnakeCase<T extends object | undefined | null> =
  T extends undefined
    ? undefined
    : T extends null
    ? null
    : T extends Date
    ? Date
    : T extends RegExp
    ? RegExp
    : T extends Array<infer U>
    ? U extends object
      ? ObjectSnakeToCamelCase<U>[]
      : U[]
    : {
        [K in keyof T as SnakeToCamelCase<K>]: T[K] extends [...infer U]
          ? U extends object
            ? [...ObjectCamelToSnakeCase<U>]
            : [...U]
          : T[K] extends Array<infer U> | undefined | null
          ? U extends object
            ? ObjectCamelToSnakeCase<U>[]
            : U[]
          : T[K] extends object | undefined | null
          ? ObjectCamelToSnakeCase<T[K]>
          : T[K];
      };
