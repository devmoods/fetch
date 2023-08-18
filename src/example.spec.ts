import 'isomorphic-fetch';

import * as crypto from 'node:crypto';
import { test } from 'vitest';

import { camelToSnakeCase, snakeToCamelCase } from '../src/casing';
import { createFetch, createRetryOn } from '../src/fetch';

if (!globalThis.crypto) {
  // @ts-ignore
  global.crypto = crypto;
}

test('example', async () => {
  // All the options are optional, so this also works:
  // `const fetch = createFetch();`

  const fetch = createFetch({
    getRootUrl: () => 'https://jsonplaceholder.typicode.com',
    timeout: 100,
    requestIdHeaderName: 'X-Custom-Header',
    headers: {
      Authorization:
        'Bearer px1Gw/EksU5UngBpn03oXV+Of9IVlll4jANbB36uR2cuEKEwFAyiJbmbG9DdgHrc4X3HLjyGdblpDBgdwkoGXw==',
    },
    retryOn: () =>
      createRetryOn({
        max: 3,
        isRetriable: () => true,
        getDelay: n => 500 * n,
      }),
  });

  fetch.intercept({
    request: request => console.log(Object.fromEntries(request.headers)),
    response: response => console.log('response', response.jsonData!),
  });

  interface Todo {
    userId: number;
    id: number;
    title: string;
    completed: boolean;
  }

  const response = await fetch<Todo[]>('/todos');

  const snakeCased = camelToSnakeCase(response.jsonData!);
  console.log(JSON.stringify(snakeCased[0], null, 2));
  console.log(snakeCased[0].user_id);

  const camelCased = snakeToCamelCase(snakeCased);
  console.log(JSON.stringify(camelCased[0], null, 2));
  console.log(camelCased[0].userId);
});
