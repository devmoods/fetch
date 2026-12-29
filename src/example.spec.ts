import * as crypto from 'node:crypto';
import EventEmitter from 'node:events';
import { createServer } from 'node:http';

import { expect, test, vi } from 'vitest';

import { camelToSnakeCase, snakeToCamelCase } from '../src/casing';
import { createFetch, createRetryOn } from '../src/fetch';

if (!globalThis.crypto) {
  // @ts-expect-error The types say it is read-only.
  global.crypto = crypto;
}

test('example', async () => {
  const onRequestHeaders = vi.fn();
  const server = createServer((req, res) => {
    onRequestHeaders(req.headers);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify([
        {
          userId: 1,
          id: 1,
          title: 'delectus aut autem',
          completed: false,
        },
      ]),
    );
  });

  server.listen(0);
  await EventEmitter.once(server, 'listening');
  const { port } = server.address() as { port: number };

  // All the options are optional, so this also works:
  // `const fetch = createFetch();`

  const fetch = createFetch({
    getRootUrl: () => `http://localhost:${port}`,
    timeout: 1000,
    requestIdHeaderName: 'X-Custom-Header',
    headers: {
      Authorization:
        'Bearer px1Gw/EksU5UngBpn03oXV+Of9IVlll4jANbB36uR2cuEKEwFAyiJbmbG9DdgHrc4X3HLjyGdblpDBgdwkoGXw==',
    },
    retryOn: () =>
      createRetryOn({
        max: 3,
        isRetriable: () => true,
        getDelay: (n) => 500 * n,
      }),
  });

  fetch.intercept({
    // oxlint-disable-next-line no-console
    request: (request) => console.log(Object.fromEntries(request.headers)),
    // oxlint-disable-next-line no-console
    response: (response) => console.log('response', response.jsonData!),
  });

  interface Todo {
    userId: number;
    id: number;
    title: string;
    completed: boolean;
  }

  try {
    const response = await fetch<Todo[]>('/todos');

    expect(onRequestHeaders).toHaveBeenCalledWith(
      expect.objectContaining({
        accept: 'application/json',
        authorization:
          'Bearer px1Gw/EksU5UngBpn03oXV+Of9IVlll4jANbB36uR2cuEKEwFAyiJbmbG9DdgHrc4X3HLjyGdblpDBgdwkoGXw==',
      }),
    );
    expect(response.jsonData).toEqual([
      {
        userId: 1,
        id: 1,
        title: 'delectus aut autem',
        completed: false,
      },
    ]);

    const snakeCased = camelToSnakeCase(response.jsonData!);

    expect(snakeCased[0]).toEqual({
      user_id: 1,
      id: 1,
      title: 'delectus aut autem',
      completed: false,
    });
    expect(snakeCased[0].user_id).toEqual(1);

    const camelCased = snakeToCamelCase(snakeCased);

    expect(camelCased[0]).toEqual({
      userId: 1,
      id: 1,
      title: 'delectus aut autem',
      completed: false,
    });
    expect(camelCased[0].userId).toEqual(1);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve(undefined))),
    );
  }
});
