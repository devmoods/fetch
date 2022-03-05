import { camelToSnakeCase, snakeToCamelCase } from './casing';
import { expect, test } from 'vitest';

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
      },
    },
  };

  const result = snakeToCamelCase(input);

  expect(result).toEqual({
    a: {
      aA: {
        bB: 1,
        c: [{ c0A: 'hello' }],
        d: date,
        e: regexp,
      },
    },
  });

  const resultArray = snakeToCamelCase([input]);
  expect(resultArray).toEqual([
    {
      a: {
        aA: {
          bB: 1,
          c: [{ c0A: 'hello' }],
          d: date,
          e: regexp,
        },
      },
    },
  ]);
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

  const result = camelToSnakeCase(input);

  expect(result).toEqual({
    a: {
      a_a: {
        b_b: 1,
        c: date,
        c_c: [{ a_a: 'hello' }],
        d: regexp,
      },
    },
  });
});

test('tuples', () => {
  interface Dto {
    tuple_identifier: [number, string, number];
  }

  const input: Dto = {
    tuple_identifier: [1, '1', 1],
  };

  // Should have type {tupleIdentifier: [number, string, number]}
  const result = snakeToCamelCase(input);
  expect(result).toEqual({ tupleIdentifier: [1, '1', 1] });
});
