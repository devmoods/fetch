import { expect, test } from 'vitest';

import {
  CamelToSnakeCase,
  SnakeToCamelCase,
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
  const date = new Date();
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
