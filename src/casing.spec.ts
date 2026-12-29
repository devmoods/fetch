import { expect, expectTypeOf, test } from 'vitest';

import {
  type CamelToSnakeCase,
  type SnakeToCamelCase,
  camelToSnakeCase,
  snakeToCamelCase,
} from './casing';

const date = new Date();
const regexp = new RegExp(/\d+/g);

test('snakeToCamelCase', () => {
  const input = {
    a: {
      a_a: {
        b_b: 1,
        c: [{ c_0_a: 'hello' }],
        d: date,
        e: regexp,
        f: null,
        g: undefined,
        h: true,
        i: false,
      },
    },
  };

  const actual = snakeToCamelCase(input);

  const expected: SnakeToCamelCase<typeof input> = {
    a: {
      aA: {
        bB: 1,
        c: [{ c0A: 'hello' }],
        d: date,
        e: regexp,
        f: null,
        g: undefined,
        h: true,
        i: false,
      },
    },
  };

  expect(actual).toEqual(expected);

  const actualArray = snakeToCamelCase([input]);

  const expectedArray: SnakeToCamelCase<(typeof input)[]> = [
    {
      a: {
        aA: {
          bB: 1,
          c: [{ c0A: 'hello' }],
          d: date,
          e: regexp,
          f: null,
          g: undefined,
          h: true,
          i: false,
        },
      },
    },
  ];

  expect(actualArray).toEqual(expectedArray);
});

test('camelToSnakeCase', () => {
  const input = {
    a: {
      aA: {
        bB: 1,
        c: date,
        cC: [{ aA: 'hello' }],
        d: regexp,
      },
    },
  };

  const actual = camelToSnakeCase(input);

  const expected: CamelToSnakeCase<typeof input> = {
    a: {
      a_a: {
        b_b: 1,
        c: date,
        c_c: [{ a_a: 'hello' }],
        d: regexp,
      },
    },
  };

  expect(actual).toEqual(expected);
});

test('tuples', () => {
  interface Dto {
    tuple_identifier: [number, string, number];
  }

  const input: Dto = {
    tuple_identifier: [1, '1', 1],
  };

  // Should have type {tupleIdentifier: [number, string, number]}
  const actual = snakeToCamelCase(input);

  const expected: SnakeToCamelCase<typeof input> = {
    tupleIdentifier: [1, '1', 1],
  };

  const identifier: [number, string, number] = actual.tupleIdentifier;

  expect(identifier).toEqual(expected.tupleIdentifier);
});

test('trailing _', () =>
  expect(snakeToCamelCase({ foo_: 1 })).toEqual({ foo: 1 }));

test('bigint', () => expect(snakeToCamelCase({ a: 1n })).toEqual({ a: 1n }));

test('Map', () =>
  expect(snakeToCamelCase({ a: new Map([[1, 2]]) })).toEqual({
    a: new Map([[1, 2]]),
  }));

test('__proto__', () => {
  const r: { admin?: boolean } = camelToSnakeCase(
    JSON.parse('{"__proto__":{"admin":true}}'),
  );

  expect(r.admin).toBe(undefined);
});

test('roundtrip å', () =>
  expect(camelToSnakeCase(snakeToCamelCase({ foo_år: 1 }))).toEqual({
    foo_år: 1,
  }));

test('types match the runtime keys', () => {
  const camel = snakeToCamelCase({
    _id: 1,
    'foo-bar': 1,
    FooBaz: 1,
    a__b: 1,
    1: 1,
  } as const);

  expect(Object.keys(camel)).toEqual(['1', 'id', 'fooBar', 'fooBaz', 'aB']);

  expectTypeOf<keyof typeof camel>().toEqualTypeOf<
    1 | 'id' | 'fooBar' | 'fooBaz' | 'aB'
  >();

  const snake = camelToSnakeCase({
    a0: 1,
    user_name: 1,
    FooBar: 1,
    1: 1,
  } as const);

  expect(Object.keys(snake)).toEqual(['1', 'a0', 'user_name', 'foo_bar']);

  expectTypeOf<keyof typeof snake>().toEqualTypeOf<
    1 | 'a0' | 'user_name' | 'foo_bar'
  >();

  expectTypeOf<SnakeToCamelCase<readonly { b_c: 1 }[]>>().toEqualTypeOf<
    readonly { bC: 1 }[]
  >();
  expectTypeOf<SnakeToCamelCase<Record<string, { b_c?: 1 }>>>().toEqualTypeOf<
    Record<string, { bC?: 1 }>
  >();
  expectTypeOf<CamelToSnakeCase<[1, 2, 3, 4, { bC: 1 }]>>().toEqualTypeOf<
    [1, 2, 3, 4, { b_c: 1 }]
  >();
});

test('long keys', () => {
  const snake = camelToSnakeCase({
    paymentMethodBillingAddressPostalCodeVerificationStatus: 1,
  } as const);

  expect(Object.keys(snake)).toEqual([
    'payment_method_billing_address_postal_code_verification_status',
  ]);

  expectTypeOf(snake).toEqualTypeOf<{
    readonly payment_method_billing_address_postal_code_verification_status: 1;
  }>();
});

test('template literal keys', () => {
  expectTypeOf<CamelToSnakeCase<Record<`fooBar${string}`, 1>>>().toEqualTypeOf<
    Record<`foo_bar${string}`, 1>
  >();
});
