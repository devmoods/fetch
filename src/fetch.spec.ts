import * as crypto from 'node:crypto';
import EventEmitter from 'node:events';
import {
  type IncomingMessage,
  type RequestListener,
  type ServerResponse,
  createServer,
} from 'node:http';
import { type AddressInfo } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { type StandardSchemaV1 } from '@standard-schema/spec';
import { type } from 'arktype';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
} from 'vitest';

import { snakeToCamelCase } from './casing';
import {
  type FetchClientOptions,
  HttpError,
  type HttpResponse,
  type RequestOptions,
  TimeoutError,
  ValidationError,
  createFetch,
  createRetryOn,
  delay,
  retry,
  timeout,
  withTimeout,
} from './fetch';

if (!globalThis.crypto) {
  // @ts-expect-error The types say it is read-only.
  globalThis.crypto = crypto;
}

const getRequestId = () => crypto.randomUUID();

type MockEndpoint<TResponse, TRequestBody> = (
  req: IncomingMessage,
  body: TRequestBody,
) => Promise<[number, TResponse]> | [number, TResponse];

async function createMockEndpoint<TResponse, TRequestBody>(
  endpoint: MockEndpoint<TResponse, TRequestBody>,
) {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const data = Buffer.concat(chunks).toString('utf-8');
      let body;
      try {
        body = JSON.parse(data || '{}');
      } catch {
        body = data;
      }
      const [statusCode, response] = await endpoint(req, body);
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  });

  server.listen(0);
  await EventEmitter.once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  return { getRootUrl: () => `http://localhost:${port}`, server };
}

test('construct createFetch', async () => {
  const fetch = createFetch();

  expect(fetch).toBeDefined();

  await expect(fetch('http://localhost:3000')).rejects.toThrow();
});

test('should parse JSON', async () => {
  const { getRootUrl } = await createMockEndpoint(() => [
    200,
    { message: 'Hello World' },
  ]);

  const fetch = createFetch({
    getRootUrl,
    retryOn: () => () => false,
    getRequestId,
  });

  const response = await fetch('/api');

  expect(response.jsonData).toEqual({ message: 'Hello World' });

  await expect(response.text()).resolves.toEqual(
    JSON.stringify({ message: 'Hello World' }),
  );
});

test('FormData', async () => {
  const onRequestHeaders = vi.fn();

  const { getRootUrl } = await createMockEndpoint((req) => {
    onRequestHeaders(req.headers);
    return [200, { message: 'Hello World' }];
  });

  const fetch = createFetch({ getRootUrl });

  const formData = new FormData();
  formData.append('test', '1234');

  await expect(
    fetch('/uploads', {
      method: 'POST',
      body: formData,
    }).then((r) => r.status),
  ).resolves.toEqual(200);

  expect(onRequestHeaders).toHaveBeenCalledWith(
    expect.objectContaining({
      'content-type': expect.stringMatching('multipart/form-data; boundary='),
    }),
  );

  await expect(
    fetch('/uploads', {
      method: 'POST',
      body: JSON.stringify({ key: 123 }),
      json: false,
    }).then((r) => r.status),
  ).resolves.toEqual(200);

  expect(onRequestHeaders).toHaveBeenCalledWith(
    expect.objectContaining({
      'content-type': expect.stringMatching('text/plain;charset=UTF-8'),
    }),
  );

  await expect(
    fetch('/uploads', {
      method: 'POST',
      body: JSON.stringify({ key: 123 }),
      headers: new Headers({ 'Content-type': 'application/json' }),
    }).then((r) => r.status),
  ).resolves.toEqual(200);

  expect(onRequestHeaders).toHaveBeenCalledWith(
    expect.objectContaining({
      'content-type': 'application/json',
    }),
  );
});

test.each([true, false])('set headers when `json=%s`', async (json) => {
  const onRequestHeaders = vi.fn();
  const { getRootUrl } = await createMockEndpoint((req) => {
    onRequestHeaders(req.headers);
    return [200, { message: 'Hello World' }];
  });

  const fetch = createFetch({
    getRootUrl,
    json,
    getRequestId: () => 'test-request',
  });
  const response = await fetch('/api', { method: 'POST', body: '{}' });

  expect(onRequestHeaders).toHaveBeenCalledWith(
    expect.objectContaining({
      accept: json ? 'application/json' : '*/*',
      'x-request-id': 'test-request',
    }),
  );

  if (json) {
    expect(onRequestHeaders).toHaveBeenCalledWith(
      expect.objectContaining({ 'content-type': 'application/json' }),
    );
    expect(response.jsonData).toBeDefined();
  } else {
    expect(onRequestHeaders).not.toHaveBeenCalledWith(
      expect.objectContaining({ 'content-type': 'application/json' }),
    );
    expect(response.jsonData).not.toBeDefined();
  }
});

test('should parse JSON for error responses', async () => {
  const { getRootUrl } = await createMockEndpoint(() => [
    401,
    { message: 'You must login' },
  ]);

  const fetch = createFetch({
    getRootUrl,
    getRequestId,
  });

  await expect(
    fetch('/api').then(null, (error) => [
      error.response.status,
      error.response.jsonData,
    ]),
  ).resolves.toEqual([401, { message: 'You must login' }]);
});

test('retry on 503', async () => {
  const { getRootUrl } = await createMockEndpoint(
    cycleStatusCodes([503, 503, 503, 200]),
  );

  const fetch = createFetch({
    getRootUrl,
    retryOn: () =>
      createRetryOn({
        max: 5,
        isRetriable: () => true,
        getDelay: (n) => 2 * n,
      }),
    getRequestId,
  });

  await expect(
    fetch('/api').then((r) => [r.status, r.jsonData!]),
  ).resolves.toEqual([200, { message: 'Hello World' }]);
});

test('retry with response body', async () => {
  const { getRootUrl } = await createMockEndpoint(cycleStatusCodes([400]));

  const fetch = createFetch({
    getRootUrl,
    retryOn: () =>
      createRetryOn({
        max: 2,
        isRetriable: () => true,
        getDelay: (n) => 0.5 * n,
      }),
    getRequestId,
  });

  await expect(
    fetch('/api', {
      method: 'POST',
      body: JSON.stringify({ message: 'Hello World' }),
    }).catch((e) => [e.response.status, e.response.jsonData!]),
  ).resolves.toEqual([400, { message: 'Hello World' }]);
});

test('retry on 503 until max by default', { timeout: 20000 }, async () => {
  const { getRootUrl } = await createMockEndpoint(
    cycleStatusCodes([503, 503, 503, 503, 503, 200]),
  );

  const fetch = createFetch({
    getRootUrl,
  });

  await expect(fetch('/api')).rejects.toThrow(HttpError);
});

test('fetch timeout', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => {
    await delay(20);
    return [200, { message: 'Hello World' }];
  });

  const fetch = createFetch({
    getRootUrl,
    getRequestId,
    timeout: 10,
    retryOn: () => () => false,
  });

  await expect(fetch('/api')).rejects.toThrow(TimeoutError);
});

test('interceptors', async () => {
  const { getRootUrl } = await createMockEndpoint(() => [
    200,
    { message: 'Hello World' },
  ]);

  const fetch = createFetch({
    getRootUrl,
    retryOn: () => () => false,
    getRequestId,
  });

  const requestInterceptor = vi.fn();
  const responseInterceptor = vi.fn();

  const removeInterceptor = fetch.intercept({
    request: requestInterceptor,
    response: responseInterceptor,
  });

  let response = await fetch('/api');

  expect(response.jsonData).toEqual({ message: 'Hello World' });

  expect(requestInterceptor).toHaveBeenCalled();
  expect(responseInterceptor).toHaveBeenCalledWith(response);

  requestInterceptor.mockClear();
  responseInterceptor.mockClear();

  removeInterceptor();

  response = await fetch('/api');

  expect(requestInterceptor).not.toHaveBeenCalled();
  expect(responseInterceptor).not.toHaveBeenCalledWith(response);
});

function cycleStatusCodes(statusCodes: number[]): MockEndpoint<object, void> {
  let callCount = 0;
  return async () => {
    const result = statusCodes[callCount % statusCodes.length];
    callCount++;
    return [result, { message: 'Hello World' } as object];
  };
}

test('retry()', async () => {
  let i = 0;

  await retry(async () => {
    if (i++ < 5) {
      throw new Error();
    }
  })();

  expect(i).toEqual(6);
});

test('retry() preserves args across retries', async () => {
  let i = 0;

  const fn = retry(async (value: string) => {
    if (i++ < 2) {
      throw new Error(value);
    }

    return value;
  });

  await expect(fn('hello')).resolves.toEqual('hello');
  expect(i).toEqual(3);
});

test('TimeoutError', () => {
  try {
    throw new TimeoutError('test');
  } catch (error) {
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as Error).name).toEqual('TimeoutError');
  }
});

test('HttpError has correct name and message', async () => {
  const { getRootUrl } = await createMockEndpoint(() => [
    404,
    { error: 'not found' },
  ]);

  const fetch = createFetch({
    getRootUrl,
    retryOn: () => () => false,
    getRequestId,
  });

  const error = await fetch('/api/resource').catch((e) => e);

  expect(error).toBeInstanceOf(HttpError);
  expect(error.name).toEqual('HttpError');
  expect(error.message).toMatch(/404/);
  expect(error.message).toMatch(/http:\/\/localhost/);
});

test('HttpError does not need a type argument', () => {
  const error: HttpError = new HttpError(new Response(null, { status: 404 }));

  // oxlint-disable-next-line typescript/no-explicit-any -- the default is `any`
  expectTypeOf(error).toEqualTypeOf<HttpError<any>>();
  expectTypeOf(error.response.jsonData).toBeAny();
});

test('createRetryOn', async () => {
  const retryOn = createRetryOn({
    max: 2,
    isRetriable: () => true,
    getDelay: () => 100,
  });

  const error = new Error();

  expect(await retryOn(error)).toEqual(true);
  expect(await retryOn(error)).toEqual(false);
  expect(await retryOn(error)).toEqual(false);
});

test('createRetryOn aborts delay', async () => {
  const controller = new AbortController();
  const retryOn = createRetryOn({
    max: 2,
    isRetriable: () => true,
    getDelay: () => 100,
    signal: controller.signal,
  });

  const pending = retryOn(new Error('retry'));

  controller.abort(new Error('aborted'));

  await expect(pending).rejects.toThrow('aborted');
});

test('timeout()', async () => {
  const { start, clear } = timeout(100);

  const result = await Promise.race([
    start(),
    delay(40).then(() => 'ok'),
  ]).finally(clear);

  expect(result).toEqual('ok');

  await expect(
    Promise.race([start(), delay(400).then(() => 'ok')]).finally(clear),
  ).rejects.toThrow(TimeoutError);
});

test('withTimeout', async () => {
  await expect(
    withTimeout((signal) => delay(200, { signal }), 100),
  ).rejects.toThrow(TimeoutError);

  await expect(
    withTimeout((signal) => delay(200, { signal }), 300),
  ).resolves.toEqual(undefined);
});

test('withTimeout aborts underlying work', async () => {
  let aborted = false;

  await expect(
    withTimeout(
      (signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        }),
      50,
    ),
  ).rejects.toThrow(TimeoutError);

  expect(aborted).toEqual(true);
});

test('fetch timeout aborts underlying request', async () => {
  let aborted = false;

  const fetch = createFetch({
    retryOn: () => () => false,
    fetch: (input, init) =>
      new Promise((_resolve, reject) => {
        const signal = input instanceof Request ? input.signal : init?.signal;

        signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(signal.reason);
          },
          { once: true },
        );
      }) as Promise<Response>,
  });

  await expect(fetch('http://example.com', { timeout: 10 })).rejects.toThrow(
    TimeoutError,
  );

  expect(aborted).toEqual(true);
});

test('fetch abort forwards caller signal reason', async () => {
  const controller = new AbortController();
  const abortReason = new Error('caller aborted');

  const fetch = createFetch({
    retryOn: () => () => false,
    fetch: (input, init) =>
      new Promise((_resolve, reject) => {
        const signal = input instanceof Request ? input.signal : init?.signal;

        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }

        signal?.addEventListener(
          'abort',
          () => {
            reject(signal.reason);
          },
          { once: true },
        );
      }) as Promise<Response>,
  });

  const pending = fetch('http://example.com', { signal: controller.signal });
  controller.abort(abortReason);

  await expect(pending).rejects.toThrow('caller aborted');
});

test('fetch abort cancels streaming response body after headers', async () => {
  const controller = new AbortController();
  const abortReason = new Error('caller aborted during stream');

  const server = createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('data: hello\n\n');
    // Intentionally never end the response so the body stream stays open
    // until the client aborts.
  });
  server.listen(0);
  await EventEmitter.once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  try {
    const fetch = createFetch({
      getRootUrl: () => `http://localhost:${port}`,
      retryOn: () => () => false,
      json: false,
    });

    const response = await fetch('/sse', { signal: controller.signal });
    const reader = response.body!.getReader();
    const first = await reader.read();

    expect(new TextDecoder().decode(first.value)).toContain('data: hello');

    const pendingRead = reader.read();
    controller.abort(abortReason);

    await expect(pendingRead).rejects.toThrow('caller aborted during stream');
  } finally {
    server.close();
  }
});

test('fetch abort cancels retry delay with caller reason', async () => {
  const controller = new AbortController();
  const abortReason = new Error('caller aborted during retry');

  const fetchFn = vi.fn(async () => {
    return new Response(JSON.stringify({ message: 'retry' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const fetch = createFetch({ fetch: fetchFn });
  const pending = fetch('http://example.com', { signal: controller.signal });

  await vi.waitFor(() => {
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  controller.abort(abortReason);

  await expect(pending).rejects.toThrow('caller aborted during retry');
});

test('fetch() transform', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => {
    await delay(20);
    return [200, [{ foo_bar: 'john' }]];
  });

  const fetch = createFetch({ getRootUrl, transform: () => [1, 2, 3] });

  await expect(fetch('/api').then((r) => r.jsonData!)).resolves.toEqual([
    1, 2, 3,
  ]);

  await expect(
    fetch<{ fooBar: string }>('/api', { transform: snakeToCamelCase }).then(
      (r) => r.jsonData!,
    ),
  ).resolves.toEqual([{ fooBar: 'john' }]);
});

test('fetch() transform request and response', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => {
    await delay(20);
    return [200, [{ foo_bar: 'john' }]];
  });

  const fetch = createFetch({
    getRootUrl,
    transform: {
      response: () => [1, 2, 3],
    },
  });

  await expect(fetch('/api').then((r) => r.jsonData!)).resolves.toEqual([
    1, 2, 3,
  ]);

  await expect(
    fetch('/api', {
      transform: {
        response: snakeToCamelCase,
      },
    }).then((r) => r.jsonData!),
  ).resolves.toEqual([{ fooBar: 'john' }]);
});

test('fetch() async transform', async () => {
  interface Raw {
    first_name: string;
  }
  interface User {
    n: string;
  }

  const { getRootUrl } = await createMockEndpoint(async () => [
    200,
    { first_name: 'john' },
  ]);

  const fetch = createFetch({ getRootUrl });
  const transform = async (d: Raw) => ({ n: d.first_name });
  const schema = type({ n: 'string' });

  const responses = [
    await fetch('/api', { transform }),
    await fetch('/api', { transform: { response: transform } }),
    await fetch('/api', { transform, schema }),
    await fetch<Raw, unknown, User>('/api', { transform }),
    await fetch('/api', {
      transform: (d: Raw): PromiseLike<User> => transform(d),
    }),
  ] as const;

  expectTypeOf(responses[0].jsonData).toEqualTypeOf<User | undefined>();
  expectTypeOf(responses[1].jsonData).toEqualTypeOf<User | undefined>();
  expectTypeOf(responses[2].jsonData).toEqualTypeOf<User | undefined>();
  expectTypeOf(responses[3].jsonData).toEqualTypeOf<User | undefined>();
  expectTypeOf(responses[4].jsonData).toEqualTypeOf<User | undefined>();

  for (const response of responses) {
    expect(response.jsonData).toEqual({ n: 'john' });
  }

  // TypeScript can not infer a mix of different types, also when all of them
  // are promises, unless the function is `async`.
  await fetch('/api', {
    // @ts-expect-error a promise and another type
    transform: (d: Raw) => (d.first_name ? Promise.resolve(1) : 'a'),
  });
  await fetch('/api', {
    // @ts-expect-error promises of different types
    transform: (d: Raw) =>
      d.first_name ? Promise.resolve(1) : Promise.resolve('a'),
  });

  const mixed = [
    await fetch('/api', {
      transform: async (d: Raw) =>
        d.first_name ? Promise.resolve(1) : ('a' as const),
    }),
    await fetch('/api', {
      transform: async (d: Raw) =>
        d.first_name ? Promise.resolve(1) : Promise.resolve('a' as const),
    }),
    await fetch<Raw, unknown, number | 'a'>('/api', {
      transform: (d) => (d.first_name ? Promise.resolve(1) : 'a'),
    }),
    await fetch<Raw, unknown, number | 'a'>('/api', {
      transform: (d) =>
        d.first_name ? Promise.resolve(1) : Promise.resolve('a' as const),
    }),
  ] as const;

  expectTypeOf(mixed[0].jsonData).toEqualTypeOf<number | 'a' | undefined>();
  expectTypeOf(mixed[1].jsonData).toEqualTypeOf<number | 'a' | undefined>();
  expectTypeOf(mixed[2].jsonData).toEqualTypeOf<number | 'a' | undefined>();
  expectTypeOf(mixed[3].jsonData).toEqualTypeOf<number | 'a' | undefined>();

  expect(mixed.map((r) => r.jsonData)).toEqual([1, 1, 1, 1]);

  // @ts-expect-error the schema does not match the transformed data
  const invalid = fetch('/api', { schema, transform: async () => ({ m: 1 }) });

  await expect(invalid).rejects.toThrow(ValidationError);
});

test('fetch() in a generic function', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => [200, 1]);
  const fetch = createFetch({ getRootUrl });

  function get<T>(url: string): Promise<HttpResponse<T>> {
    return fetch<T>(url);
  }

  const load = <T>(url: string): Promise<T> =>
    fetch<T>(url).then((r) => r.jsonData!);

  async function list<T>(url: string): Promise<{ data: T }> {
    const data: T = (await fetch<T>(url)).jsonData!;
    return { data };
  }

  async function replace<T>(url: string, data: T) {
    const response = await fetch<T>(url);
    response.jsonData = data;
    return response;
  }

  function map<T, U>(
    url: string,
    transform: (data: T) => Promise<U>,
  ): Promise<HttpResponse<U>> {
    return fetch(url, { transform });
  }

  function validate<T, S extends StandardSchemaV1<T>>(url: string, schema: S) {
    return fetch<T, unknown, T, unknown, S>(url, { schema });
  }

  expect((await get<number>('/api')).jsonData).toEqual(1);
  expect(await load<number>('/api')).toEqual(1);
  expect(await list<number>('/api')).toEqual({ data: 1 });
  expect((await replace('/api', 2)).jsonData).toEqual(2);
  expect((await map('/api', async (x: number) => x + 1)).jsonData).toEqual(2);
  expect((await validate('/api', type('number'))).jsonData).toEqual(1);
});

test('fetch() transform with a generic', async () => {
  interface Raw {
    foo_bar: string;
  }
  interface Camel {
    fooBar: string;
  }

  const fetch = createFetch({
    fetch: async () => Response.json({ foo_bar: 'john' }),
  });
  const url = 'http://x.test';
  const schema = type({ fooBar: 'string' });

  const responses = [
    await fetch<Raw>(url, { transform: snakeToCamelCase }),
    await fetch<Raw>(url, { transform: { response: snakeToCamelCase } }),
    await fetch<Raw>(url, { transform: (data) => snakeToCamelCase(data) }),
    await fetch<Raw>(url, { transform: async (x) => snakeToCamelCase(x) }),
    await fetch<Raw>(url, { transform: snakeToCamelCase, schema }),
    await fetch<Camel>(url, { transform: snakeToCamelCase }),
    await fetch(url, { transform: (data: Raw) => snakeToCamelCase(data) }),
  ] as const;

  for (const response of responses) {
    expect(response.jsonData).toEqual({ fooBar: 'john' });
  }

  type Data = NonNullable<(typeof responses)[number]['jsonData']>;

  expectTypeOf<Data>().toEqualTypeOf<Camel>();
});

test('fetch() transform with a generic with optional keys', async () => {
  const fetch = createFetch({
    fetch: async () => Response.json({ id: 1, foo_bar: 'john' }),
  });

  const response = await fetch<{ id: number; foo_bar?: string }>(
    'http://x.test',
    { transform: snakeToCamelCase },
  );

  expect(response.jsonData).toEqual({ id: 1, fooBar: 'john' });

  expectTypeOf(response.jsonData!).toEqualTypeOf<{
    id: number;
    fooBar?: string;
  }>();
});

test('fetch() transform with a generic keeps the type if it fits', async () => {
  interface Raw {
    foo_bar: string;
  }

  const fetch = createFetch({
    fetch: async () => Response.json({ data: { foo_bar: 'john' } }),
  });
  const url = 'http://x.test';

  // oxlint-disable-next-line typescript/no-explicit-any -- the result of `transform` must be `any`
  const response = await fetch<Raw>(url, { transform: (x: any) => x.data });

  expect(response.jsonData).toEqual({ foo_bar: 'john' });

  expectTypeOf(response.jsonData!).toEqualTypeOf<Raw>();

  // @ts-expect-error The result is not `Raw`, or `Raw` in camelCase.
  await fetch<Raw>(url, { transform: () => ({ other: 1 }) });
});

test('fetch() schema', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => {
    await delay(20);
    return [200, { name: 'john' }];
  });

  const fetch = createFetch({ getRootUrl });

  const user = type({ name: 'string' });

  const response = await fetch('/api', { schema: user });

  const data = response.jsonData!;

  expectTypeOf(data).toEqualTypeOf<{ name: string }>();
});

test('fetch() schema + transform', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => {
    await delay(20);
    return [200, { foo_bar: 'john' }];
  });

  const fetch = createFetch({
    getRootUrl,
    transform: snakeToCamelCase,
  });

  const user = type({ fooBar: 'string' });

  const response = await fetch('/api', {
    schema: user,
  });

  const data = response.jsonData!;

  expectTypeOf(data).toEqualTypeOf<{ fooBar: string }>();
});

test('fetch() schema validation error', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => {
    await delay(20);
    return [200, { nme: 'john' }];
  });

  const fetch = createFetch({ getRootUrl, transform: {} });

  const user = type({ name: 'string' });

  await expect(fetch('/api', { schema: user })).rejects.toThrow(
    ValidationError,
  );
});

test('ValidationError has issues and data', async () => {
  const { getRootUrl } = await createMockEndpoint(async () => [
    200,
    { nme: 'john' },
  ]);

  const fetch = createFetch({ getRootUrl });
  const user = type({ name: 'string' });

  const error = await fetch('/api', { schema: user }).catch((e) => e);

  expect(error).toBeInstanceOf(ValidationError);
  expect(error.name).toEqual('ValidationError');
  expect(error.issues.length).toBeGreaterThan(0);
  expect(error.data).toEqual({ nme: 'john' });
});

test('response interceptor is called for error responses', async () => {
  const { getRootUrl } = await createMockEndpoint(() => [
    401,
    { error: 'unauthorized' },
  ]);

  const fetch = createFetch({
    getRootUrl,
    retryOn: () => () => false,
    getRequestId,
  });

  const responseInterceptor = vi.fn();
  fetch.intercept({ response: responseInterceptor });

  await expect(fetch('/api')).rejects.toThrow(HttpError);

  expect(responseInterceptor).toHaveBeenCalledOnce();
  expect(responseInterceptor.mock.calls[0][0].status).toEqual(401);
});

test('per-request retryOn overrides client retryOn', async () => {
  const { getRootUrl } = await createMockEndpoint(cycleStatusCodes([503, 200]));

  const fetch = createFetch({
    getRootUrl,
    retryOn: () => () => false,
    getRequestId,
  });

  const response = await fetch('/api', {
    retryOn: createRetryOn({
      max: 2,
      isRetriable: () => true,
      getDelay: () => 0,
    }),
  });

  expect(response.status).toEqual(200);
});

test('withTimeout(fn, 0) does not time out', async () => {
  // If withTimeout started a setTimeout(..., 0), the signal would be aborted
  // before the 50ms delay completes and the promise would reject. Resolving
  // confirms that no timer is set when ms <= 0.
  await expect(
    withTimeout((signal) => delay(50, { signal }), 0),
  ).resolves.toEqual(undefined);
});

test('withTimeout(fn, Infinity) does not time out', async () => {
  await expect(
    withTimeout((signal) => delay(50, { signal }), Infinity),
  ).resolves.toEqual(undefined);
});

test('withTimeout throws immediately if signal is already aborted', async () => {
  const controller = new AbortController();
  const reason = new Error('pre-aborted');
  controller.abort(reason);

  await expect(
    withTimeout((signal) => delay(100, { signal }), 500, {
      signal: controller.signal,
    }),
  ).rejects.toThrow('pre-aborted');
});

test('withTimeout times out when fn ignores the signal', async () => {
  let signal!: AbortSignal;

  const error = await withTimeout((s) => {
    signal = s;
    return delay(200).then(() => 'task done');
  }, 20).catch((e) => e);

  expect(error).toBeInstanceOf(TimeoutError);
  expect(signal.reason).toBe(error);
});

test.each([500, 0, Infinity])(
  'withTimeout(fn, %s) rejects with the reason of the parent signal when fn ignores it',
  async (ms) => {
    const controller = new AbortController();
    const reason = new Error('parent aborted');
    setTimeout(() => controller.abort(reason), 20);

    await expect(
      withTimeout(() => delay(200), ms, { signal: controller.signal }),
    ).rejects.toBe(reason);
  },
);

test('withTimeout rejects when the parent signal is aborted inside fn', async () => {
  const controller = new AbortController();
  const reason = new Error('parent aborted');

  await expect(
    withTimeout(
      () => {
        controller.abort(reason);
        return delay(200);
      },
      500,
      { signal: controller.signal },
    ),
  ).rejects.toBe(reason);
});

test('withTimeout lets fn reject with its own error on abort', async () => {
  const error = new Error('own error');

  await expect(
    withTimeout(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(error));
        }),
      20,
    ),
  ).rejects.toBe(error);
});

test('withTimeout handles a late rejection from fn', async () => {
  const onUnhandled = vi.fn();
  process.on('unhandledRejection', onUnhandled);

  try {
    await expect(
      withTimeout(async () => {
        await delay(40);
        throw new Error('late');
      }, 10),
    ).rejects.toThrow(TimeoutError);

    await delay(60);

    expect(onUnhandled).not.toHaveBeenCalled();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test.each([500, 0])(
  'withTimeout(fn, %s) removes timers and listeners when done',
  async (ms) => {
    vi.useFakeTimers();

    try {
      const { signal } = new AbortController();
      const added = vi.spyOn(AbortSignal.prototype, 'addEventListener');
      const removed = vi.spyOn(AbortSignal.prototype, 'removeEventListener');

      await withTimeout(async () => 'ok', ms, { signal });

      await expect(
        withTimeout(
          () => {
            throw new Error('sync');
          },
          ms,
          { signal },
        ),
      ).rejects.toThrow('sync');

      const listeners = added.mock.calls.map(([, listener]) => listener);

      expect(listeners).toHaveLength(1);
      expect(removed.mock.calls.map(([, listener]) => listener)).toContain(
        listeners[0],
      );
      expect(vi.getTimerCount()).toEqual(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  },
);

describe('without AbortSignal.any', () => {
  const originalAny = AbortSignal.any;

  beforeEach(() => {
    // @ts-expect-error The types say it always exists.
    delete AbortSignal.any;
  });

  afterEach(() => {
    AbortSignal.any = originalAny;
    vi.restoreAllMocks();
  });

  test('withTimeout forwards the abort of the parent signal', async () => {
    const controller = new AbortController();
    const reason = new Error('parent aborted');
    let signal!: AbortSignal;

    const pending = withTimeout(
      (s) => {
        signal = s;
        return delay(200);
      },
      500,
      { signal: controller.signal },
    );
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(signal.reason).toBe(reason);
  });

  test('withTimeout times out', async () => {
    const parent = new AbortController();
    let signal!: AbortSignal;

    await expect(
      withTimeout(
        (s) => {
          signal = s;
          return delay(200);
        },
        10,
        { signal: parent.signal },
      ),
    ).rejects.toThrow(TimeoutError);

    expect(signal.reason).toBeInstanceOf(TimeoutError);
    expect(parent.signal.aborted).toEqual(false);
  });

  test('withTimeout removes the listener on the parent signal', async () => {
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');

    await withTimeout(async () => 'ok', 500, { signal });

    await expect(
      withTimeout(
        () => {
          throw new Error('sync');
        },
        500,
        { signal },
      ),
    ).rejects.toThrow('sync');
    await expect(withTimeout(() => delay(50), 10, { signal })).rejects.toThrow(
      TimeoutError,
    );

    const listeners = added.mock.calls.map(([, listener]) => listener);

    expect(listeners).toHaveLength(3);
    expect(removed.mock.calls.map(([, listener]) => listener)).toEqual(
      listeners,
    );
  });

  test('fetch with timeout and signal', async () => {
    const { getRootUrl } = await createMockEndpoint(async (req) => {
      await delay(req.url === '/slow' ? 200 : 0);
      return [200, { ok: true }];
    });
    const fetch = createFetch({ getRootUrl, timeout: 1000 });

    const controller = new AbortController();
    const { signal } = controller;

    const response = await fetch('/api', { signal });

    expect(response.jsonData).toEqual({ ok: true });

    const pending = fetch('/slow', { signal });
    setTimeout(() => controller.abort(new Error('caller aborted')), 20);

    await expect(pending).rejects.toThrow('caller aborted');
  });
});

describe('without signal.reason', () => {
  const originalReason = Object.getOwnPropertyDescriptor(
    AbortSignal.prototype,
    'reason',
  )!;
  const originalAny = AbortSignal.any;

  beforeEach(() => {
    Object.defineProperty(AbortSignal.prototype, 'reason', {
      configurable: true,
      get: () => undefined,
    });
  });

  afterEach(() => {
    Object.defineProperty(AbortSignal.prototype, 'reason', originalReason);
    AbortSignal.any = originalAny;
  });

  test('delay', async () => {
    const controller = new AbortController();
    const { signal } = controller;

    const pending = delay(200, { signal });
    controller.abort();

    await expect(pending).rejects.toEqual(new Error('Aborted'));
    await expect(delay(200, { signal })).rejects.toEqual(new Error('Aborted'));
  });

  test('timeout() times out', async () => {
    await expect(timeout(10).start()).rejects.toThrow(TimeoutError);
  });

  test('timeout() parent abort', async () => {
    const controller = new AbortController();
    const { signal } = controller;

    const pending = timeout(200, { signal }).start();
    controller.abort();

    await expect(pending).rejects.toEqual(new Error('Aborted'));
    await expect(timeout(200, { signal }).start()).rejects.toEqual(
      new Error('Aborted'),
    );
  });

  test.each([true, false])(
    'withTimeout times out, AbortSignal.any=%s',
    async (hasAny) => {
      if (!hasAny) {
        // @ts-expect-error The types say it always exists.
        delete AbortSignal.any;
      }
      const { signal } = new AbortController();

      for (const options of [{}, { signal }]) {
        await expect(
          withTimeout(() => delay(200), 10, options),
        ).rejects.toThrow(TimeoutError);
        // `delay` rejects first here.
        await expect(
          withTimeout((s) => delay(200, { signal: s }), 10, options),
        ).rejects.toThrow(TimeoutError);
      }
    },
  );

  test.each([500, 0])('withTimeout parent abort, ms=%s', async (ms) => {
    const controller = new AbortController();
    const { signal } = controller;

    const pending = withTimeout(() => delay(200), ms, { signal });
    controller.abort();

    await expect(pending).rejects.toEqual(new Error('Aborted'));
    await expect(withTimeout(() => delay(200), ms, { signal })).rejects.toThrow(
      'Aborted',
    );
  });

  test('withTimeout uses the reason of the parent signal', async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const reason = new Error('parent aborted');

    const pending = withTimeout(() => delay(200), 500, { signal });
    Object.defineProperty(signal, 'reason', { value: reason });
    controller.abort();

    await expect(pending).rejects.toBe(reason);
  });

  test.each([
    ['withTimeout', (signal) => withTimeout(() => delay(200), 500, { signal })],
    [
      'withTimeout, ms=0',
      (signal) => withTimeout(() => delay(200), 0, { signal }),
    ],
    [
      'withTimeout where delay rejects first',
      (signal) =>
        withTimeout((s) => delay(200, { signal: s }), 500, { signal }),
    ],
    [
      'nested withTimeout',
      (signal) =>
        withTimeout(
          (s) => withTimeout(() => delay(200), 500, { signal: s }),
          500,
          { signal },
        ),
    ],
    ['timeout()', (signal) => timeout(500, { signal }).start()],
    [
      'fetch',
      async (signal) => {
        const { getRootUrl } = await createMockEndpoint(async () => {
          await delay(200);
          return [200, { ok: true }];
        });
        return createFetch({ getRootUrl, timeout: 500 })('/api', { signal });
      },
    ],
  ] as [string, (signal: AbortSignal) => Promise<unknown>][])(
    'a timeout on the parent signal gives TimeoutError: %s',
    async (_, run) => {
      for (const hasAny of [true, false]) {
        if (!hasAny) {
          // @ts-expect-error The types say it always exists.
          delete AbortSignal.any;
        }

        const parent = timeout(50);
        parent.start().catch(() => {});

        await expect(run(parent.signal)).rejects.toThrow(TimeoutError);
        // Already aborted.
        await expect(run(parent.signal)).rejects.toThrow(TimeoutError);
      }
    },
  );

  test('fetch retries a timeout by default', async () => {
    const onRequest = vi.fn();
    const { getRootUrl } = await createMockEndpoint(async () => {
      onRequest();
      await delay(onRequest.mock.calls.length === 1 ? 500 : 0);
      return [200, { ok: true }];
    });
    const fetch = createFetch({ getRootUrl, timeout: 200 });

    const response = await fetch('/api');

    expect(response.jsonData).toEqual({ ok: true });
    expect(onRequest).toHaveBeenCalledTimes(2);
  });

  test('fetch abort', async () => {
    const { getRootUrl } = await createMockEndpoint(async () => {
      await delay(200);
      return [200, { ok: true }];
    });
    const fetch = createFetch({ getRootUrl, timeout: 1000 });
    const controller = new AbortController();

    const pending = fetch('/api', { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);

    await expect(pending).rejects.toEqual(new Error('Aborted'));
  });
});

test('withTimeout supports limits above the setTimeout maximum', async () => {
  await expect(
    withTimeout(() => delay(50).then(() => 'ok'), 2 ** 31),
  ).resolves.toEqual('ok');
});

test('delay rejects immediately if signal is already aborted', async () => {
  const controller = new AbortController();
  const reason = new Error('pre-aborted');
  controller.abort(reason);

  await expect(delay(1000, { signal: controller.signal })).rejects.toThrow(
    'pre-aborted',
  );
});

test('timeout() with already-aborted signal rejects start() immediately', async () => {
  const controller = new AbortController();
  const reason = new Error('pre-aborted');
  controller.abort(reason);

  const { start, clear } = timeout(1000, { signal: controller.signal });

  await expect(start()).rejects.toThrow('pre-aborted');

  clear();
});

const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status });

async function serve(h: RequestListener) {
  const s = createServer(h);
  s.listen(0);
  await EventEmitter.once(s, 'listening');
  return `http://localhost:${(s.address() as AddressInfo).port}`;
}

const cap = (init: FetchClientOptions, opts: RequestOptions) => {
  let r!: Request;
  const f = createFetch({
    ...init,
    fetch: async (x) => {
      r = x as Request;
      return json({});
    },
  });
  return f('http://x.test', opts).then(() => r);
};

test('Headers instance', async () => {
  expect(
    (await cap({}, { headers: new Headers({ 'x-a': '1' }) })).headers.get(
      'x-a',
    ),
  ).toBe('1');
});

test('Headers array', async () => {
  expect((await cap({}, { headers: [['x-a', '1']] })).headers.get('x-a')).toBe(
    '1',
  );
});

test('default Headers instance', async () => {
  expect(
    (await cap({ headers: new Headers({ 'x-a': '1' }) }, {})).headers.get(
      'x-a',
    ),
  ).toBe('1');
});

test('referrerPolicy', async () => {
  const r = await cap(
    {},
    { referrerPolicy: 'no-referrer', referrer: 'about:client' },
  );

  expect(r.referrerPolicy).toBe('no-referrer');
});

test('schema on error response', async () => {
  const f = createFetch({ fetch: async () => json({ e: 1 }, 404) });

  await expect(
    f('http://x.test', { schema: type({ name: 'string' }) }),
  ).rejects.toThrow(HttpError);
});

test('transform throws on error response', async () => {
  const f = createFetch({ fetch: async () => json({ e: 1 }, 404) });

  await expect(
    f('http://x.test', {
      transform: (d: { items: unknown[] }) => d.items.map((x) => x),
    }),
  ).rejects.toThrow(HttpError);
});

test('timeout while body stalls', { timeout: 1500 }, async () => {
  const u = await serve((_, res) => {
    res.writeHead(200);
    res.write('{"a":');
  });

  await expect(
    createFetch({ timeout: 100, retryOn: () => () => false })(u),
  ).rejects.toThrow(TimeoutError);
});

test('abort while body stalls', { timeout: 1500 }, async () => {
  const u = await serve((_, res) => {
    res.writeHead(200);
    res.write('{"a":');
  });
  const c = new AbortController();
  setTimeout(() => c.abort(new Error('bye')), 100);

  await expect(
    createFetch({ retryOn: () => () => false })(u, { signal: c.signal }),
  ).rejects.toThrow('bye');
});

test('connection lost in body', { timeout: 1500 }, async () => {
  const u = await serve((_, res) => {
    res.writeHead(200, { 'content-length': 100 });
    res.write('{"a":');
    setTimeout(() => res.destroy(), 50);
  });

  await expect(
    createFetch({ retryOn: () => () => false })(u),
  ).rejects.toThrow();
});

test(
  'abort is not retried with custom retryOn',
  { timeout: 1500 },
  async () => {
    const c = new AbortController();
    const f = createFetch({
      fetch: async (r) => {
        await delay(10000, { signal: (r as Request).signal });
        return json({});
      },
      retryOn: () =>
        createRetryOn({ max: 5, isRetriable: () => true, getDelay: () => 500 }),
    });
    setTimeout(() => c.abort(new Error('bye')), 20);
    const t = Date.now();

    await expect(f('http://x.test', { signal: c.signal })).rejects.toThrow(
      'bye',
    );
    expect(Date.now() - t).toBeLessThan(300);
  },
);

test('abort in custom retry delay', { timeout: 1500 }, async () => {
  const c = new AbortController();
  const f = createFetch({
    fetch: async () => json({}, 503),
    retryOn: () =>
      createRetryOn({ max: 5, isRetriable: () => true, getDelay: () => 700 }),
  });
  setTimeout(() => c.abort(new Error('bye')), 20);
  const t = Date.now();

  await expect(f('http://x.test', { signal: c.signal })).rejects.toThrow('bye');
  expect(Date.now() - t).toBeLessThan(300);
});

test('client signal cancels retry delay', { timeout: 1500 }, async () => {
  const c = new AbortController();
  const f = createFetch({ fetch: async () => json({}, 503), signal: c.signal });
  setTimeout(() => c.abort(new Error('bye')), 20);
  const t = Date.now();

  await expect(f('http://x.test')).rejects.toThrow('bye');
  expect(Date.now() - t).toBeLessThan(300);
});

test.each(['request', 'client'])(
  'stream body in %s options keeps http error',
  async (where) => {
    const init = {
      method: 'POST',
      body: new Blob(['x']).stream(),
      duplex: 'half',
    };
    const f = createFetch({
      fetch: async (r) => {
        await (r as Request).text();
        return json({}, 503);
      },
      retryOn: () =>
        createRetryOn({ max: 3, isRetriable: () => true, getDelay: () => 0 }),
      ...(where === 'client' ? init : {}),
    });

    await expect(
      f('http://x.test', where === 'request' ? init : {}),
    ).rejects.toThrow(HttpError);
  },
);

test('timeout() parent abort', { timeout: 1500 }, async () => {
  const c = new AbortController();
  const t = timeout(500, { signal: c.signal });
  const p = t.start();
  c.abort(new Error('bye'));

  await expect(p).rejects.toThrow('bye');
});

test(
  'timeout() parent abort after clear+start',
  { timeout: 1500 },
  async () => {
    const c = new AbortController();
    const t = timeout(300, { signal: c.signal });
    t.clear();
    const p = t.start();
    c.abort(new Error('bye'));

    await expect(p).rejects.toThrow('bye');
  },
);

test('timeout(Infinity)', async () => {
  const t = timeout(Infinity);

  await expect(
    Promise.race([t.start(), delay(50).then(() => 'ok')]).finally(t.clear),
  ).resolves.toBe('ok');
});

test('delay(2**31)', async () => {
  const c = new AbortController();

  await expect(
    Promise.race([
      delay(2 ** 31, { signal: c.signal }),
      delay(50).then(() => 'ok'),
    ]),
  ).resolves.toBe('ok');
});

test('delay non-Error reason', async () => {
  const c = new AbortController();
  c.abort('why');

  await expect(delay(10, { signal: c.signal })).rejects.toBe('why');
});

test('interceptor removed while running', async () => {
  const f = createFetch({ fetch: async () => json({}) });
  const off = f.intercept({ request: () => off() });
  const second = vi.fn();
  f.intercept({ request: second });
  await f('http://x.test');

  expect(second).toHaveBeenCalledOnce();
});

test.each([0, 5000])(
  'abort of a stream works after GC, timeout=%s',
  { timeout: 3000 },
  async (ms) => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc');
    const url = await serve((_, res) => {
      res.writeHead(200);
      res.write('x');
    });
    const c = new AbortController();
    const fetch = createFetch({ json: false, timeout: ms });
    const reader = (await fetch(url, { signal: c.signal })).body!.getReader();
    await reader.read();
    const pending = reader.read();

    for (let i = 0; i < 5; i++) {
      await delay(20);
      gc();
    }
    c.abort(new Error('bye'));

    await expect(pending).rejects.toThrow('bye');
  },
);

test('lost connection on an error response gives HttpError', async () => {
  const url = await serve((_, res) => {
    res.writeHead(500, { 'content-length': 100 });
    res.write('{');
    setTimeout(() => res.destroy(), 20);
  });
  const error = await createFetch()(url).catch((e) => e);

  expect(error).toBeInstanceOf(HttpError);
  expect(error.response.jsonData).toBe(undefined);
});

test('a transform that throws on a success response rejects', async () => {
  const f = createFetch({ fetch: async () => json({}) });

  await expect(
    f('http://x.test', {
      transform: () => {
        throw new Error('bad');
      },
    }),
  ).rejects.toThrow('bad');
});

test('a body that is not JSON gives no jsonData', async () => {
  const f = createFetch({ fetch: async () => new Response('<html>') });

  expect((await f('http://x.test')).jsonData).toBe(undefined);
});

describe('schema when the response is not JSON', () => {
  const schema = type({ name: 'string' });

  test.each([
    ['HTML', '<html>', 200],
    ['broken JSON', '{"name":', 201],
  ])('rejects %s', async (_name, body, status) => {
    const transform = vi.fn();
    const f = createFetch({
      fetch: async () => new Response(body, { status }),
    });
    const error = await f('http://x.test', { schema, transform }).catch(
      (e) => e,
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.issues).toEqual([{ message: 'The response is not JSON' }]);
    expect(error.data).toBe(body);
    expect(transform).not.toHaveBeenCalled();
  });

  test.each([
    ['GET', 200],
    ['GET', 204],
    ['GET', 304],
    ['HEAD', 200],
  ])('skips an empty body, %s %s', async (method, status) => {
    const url = await serve((_, res) => {
      res.writeHead(status, { 'content-type': 'text/html' });
      res.end();
    });
    const response = await createFetch()(url, { method, schema });

    expect(response.status).toBe(status);
    expect(response.jsonData).toBe(undefined);
  });

  test.each([
    ['POST', 1],
    ['GET', 3],
  ])('%s is sent %s times when all errors are retried', async (method, n) => {
    const fetch = vi.fn(async () => new Response('OK'));
    const f = createFetch({
      fetch,
      retryOn: () =>
        createRetryOn({ max: 3, isRetriable: () => true, getDelay: () => 0 }),
    });

    await expect(f('http://x.test', { method, schema })).rejects.toThrow(
      ValidationError,
    );
    expect(fetch).toHaveBeenCalledTimes(n);
  });

  test('gives HttpError for an error response', async () => {
    const f = createFetch({
      fetch: async () => new Response('<html>', { status: 404 }),
    });

    await expect(f('http://x.test', { schema })).rejects.toThrow(HttpError);
  });

  test('is ignored with `json: false`', async () => {
    const f = createFetch({ fetch: async () => new Response('<html>') });
    const response = await f('http://x.test', { schema, json: false });

    await expect(response.text()).resolves.toBe('<html>');
  });
});

test('signal: null on a request ignores the client signal', async () => {
  const f = createFetch({
    fetch: async () => json({}),
    signal: AbortSignal.abort(),
  });

  await expect(f('http://x.test')).rejects.toThrow();
  await expect(f('http://x.test', { signal: null })).resolves.toBeDefined();
});

test('abort of a request in flight works after GC', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc');
  const onAbort = vi.fn();
  const fetch = createFetch({
    fetch: (request) =>
      new Promise((_resolve, reject) => {
        const { signal } = request as Request;
        signal.addEventListener('abort', () => {
          onAbort();
          reject(signal.reason);
        });
      }),
  });

  const controller = new AbortController();
  const pending = fetch('http://x.test', { signal: controller.signal });

  for (let i = 0; i < 4; i++) {
    await delay(20);
    gc();
  }

  controller.abort(new Error('bye'));

  await expect(pending).rejects.toThrow('bye');
  expect(onAbort).toHaveBeenCalledOnce();
});

test.each<[string, (res: ServerResponse) => void]>([
  ['stalls', () => {}],
  ['loses connection', (res) => setTimeout(() => res.destroy(), 20)],
])(
  'an answered POST is not sent again when its body %s',
  { timeout: 3000 },
  async (_name, onBody) => {
    const onRequest = vi.fn();
    const url = await serve((_, res) => {
      onRequest();
      res.writeHead(201, { 'content-length': 100 });
      res.write('{"a":');
      onBody(res);
    });
    const fetch = createFetch({
      timeout: 200,
      retryOn: () =>
        createRetryOn({ max: 3, isRetriable: () => true, getDelay: () => 0 }),
    });

    await expect(fetch(url, { method: 'POST', body: '{}' })).rejects.toThrow();
    expect(onRequest).toHaveBeenCalledOnce();
  },
);

test.each([
  [400, 1],
  [503, 3],
])(
  'status %s with a stalled body gives HttpError after %s requests',
  { timeout: 3000 },
  async (status, count) => {
    const onRequest = vi.fn();
    const url = await serve((_, res) => {
      onRequest();
      res.writeHead(status);
      res.write('{"a":');
    });
    const fetch = createFetch({
      timeout: 200,
      retryOn: () =>
        createRetryOn({
          max: 3,
          isRetriable: (error) =>
            error instanceof TimeoutError ||
            (error instanceof HttpError && error.response.status === 503),
          getDelay: () => 0,
        }),
    });

    const error = await fetch(url, { method: 'POST', body: '{}' }).catch(
      (e) => e,
    );

    expect(error).toBeInstanceOf(HttpError);
    expect(error.response.status).toBe(status);
    expect(onRequest).toHaveBeenCalledTimes(count);
  },
);

test('transform.response keeps its `this`', async () => {
  class Transform {
    key = 'x';
    response(data: unknown) {
      return { [this.key]: data };
    }
  }
  const fetch = createFetch({ fetch: async () => json(1) });
  const response = await fetch('http://x.test', { transform: new Transform() });

  expect(response.jsonData).toEqual({ x: 1 });
});

test.each([
  [undefined, undefined],
  ['get', undefined],
  [undefined, 'GET'],
])(
  'GET is retried when the body stalls, method=%s, client method=%s',
  { timeout: 3000 },
  async (method, clientMethod) => {
    const onRequest = vi.fn();
    const url = await serve((_, res) => {
      onRequest();
      res.writeHead(200);
      if (onRequest.mock.calls.length === 1) {
        res.write('{"a":');
      } else {
        res.end('{"a":1}');
      }
    });
    const fetch = createFetch({
      method: clientMethod,
      timeout: 200,
      retryOn: () =>
        createRetryOn({
          max: 3,
          isRetriable: (error) => error instanceof TimeoutError,
          getDelay: () => 0,
        }),
    });

    expect((await fetch(url, { method })).jsonData).toEqual({ a: 1 });
    expect(onRequest).toHaveBeenCalledTimes(2);
  },
);

test('undefined in request options keeps the client defaults', async () => {
  let request!: Request;
  const onRequest = async (input: RequestInfo | URL) => {
    request = input as Request;
    return json(1);
  };

  const fetch = createFetch({ fetch: onRequest });
  await fetch('http://x.test', { credentials: undefined });

  expect(request.credentials).toBe('include');

  const post = createFetch({ fetch: onRequest, method: 'POST', body: '{}' });
  await post('http://x.test', { method: undefined, body: undefined });

  expect(request.method).toBe('POST');
  expect(request.headers.get('content-type')).toBe('application/json');
  expect(await request.text()).toBe('{}');
});

test('a default string body is sent as JSON', async () => {
  let request!: Request;
  const onRequest = async (input: RequestInfo | URL) => {
    request = input as Request;
    return json(1);
  };

  const post = createFetch({ fetch: onRequest, method: 'POST', body: '{}' });
  await post('http://x.test');

  expect(request.headers.get('content-type')).toBe('application/json');

  const postText = createFetch({
    fetch: onRequest,
    method: 'POST',
    body: 'a',
    headers: { 'Content-Type': 'text/plain' },
  });
  await postText('http://x.test');

  expect(request.headers.get('content-type')).toBe('text/plain');
});

test('null in request options removes the client default', async () => {
  let request!: Request;
  const fetch = createFetch({
    fetch: async (input) => {
      request = input as Request;
      return json(1);
    },
    method: 'POST',
    body: '{}',
  });

  await fetch('http://x.test', { method: 'GET', body: null });

  expect(request.method).toBe('GET');
  expect(request.body).toBe(null);
});

test('undefined in client options keeps defaults', async () => {
  let request!: Request;
  const fetch = createFetch({
    fetch: async (input) => {
      request = input as Request;
      return json(1);
    },
    credentials: undefined,
  });

  await fetch('http://x.test');

  expect(request.credentials).toBe('include');
});

test('createFetch resolves globalThis.fetch lazily at request time', async () => {
  const fetch = createFetch();
  const mockFetch = vi.fn(async () => json({ ok: true }));

  vi.stubGlobal('fetch', mockFetch);
  try {
    const response = await fetch('http://x.test');

    expect(response.jsonData).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('default getRequestId falls back when crypto.randomUUID is unavailable', async () => {
  const originalCrypto = globalThis.crypto;
  vi.stubGlobal('crypto', {
    getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
  });

  try {
    const request = await cap({}, {});

    expect(request.headers.get('x-request-id')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each<[string, RequestOptions]>([
  ['schema validation', { schema: type({ name: 'string' }) }],
  [
    'transform',
    {
      transform: () => {
        throw new Error('bad transform');
      },
    },
  ],
])(
  'an answered POST is not retried when %s fails',
  async (_name, requestOptions) => {
    const fetchFn = vi.fn(async () => json({ wrong: 1 }));
    const fetch = createFetch({
      fetch: fetchFn,
      retryOn: () =>
        createRetryOn({ max: 3, isRetriable: () => true, getDelay: () => 0 }),
    });

    await expect(
      fetch('http://x.test', { method: 'POST', ...requestOptions }),
    ).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledOnce();
  },
);

test.each([true, false])(
  'an answered POST is not retried when a response interceptor throws, json=%s',
  async (useJson) => {
    const fetchFn = vi.fn(async () => json({ ok: true }));
    const fetch = createFetch({
      fetch: fetchFn,
      json: useJson,
      retryOn: () =>
        createRetryOn({ max: 3, isRetriable: () => true, getDelay: () => 0 }),
    });
    fetch.intercept({
      response: () => {
        throw new Error('interceptor failed');
      },
    });

    await expect(fetch('http://x.test', { method: 'POST' })).rejects.toThrow(
      'interceptor failed',
    );
    expect(fetchFn).toHaveBeenCalledOnce();
  },
);

test('GET is still retried when schema validation fails on valid JSON', async () => {
  const fetchFn = vi.fn(async () => json({ wrong: 1 }));
  const fetch = createFetch({
    fetch: fetchFn,
    retryOn: () =>
      createRetryOn({ max: 3, isRetriable: () => true, getDelay: () => 0 }),
  });

  await expect(
    fetch('http://x.test', { schema: type({ name: 'string' }) }),
  ).rejects.toThrow(ValidationError);
  expect(fetchFn).toHaveBeenCalledTimes(3);
});

test('custom retryOn factory receives the request signal', async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const fetch = createFetch({
      fetch: async () => json({}, 503),
      retryOn: (signal) =>
        createRetryOn({
          max: 5,
          isRetriable: () => true,
          getDelay: () => 10_000,
          signal,
        }),
    });

    const pending = fetch('http://x.test', { signal: controller.signal });
    await vi.waitFor(() => {
      expect(vi.getTimerCount()).toBe(1);
    });

    controller.abort(new Error('cancelled'));

    await expect(pending).rejects.toThrow('cancelled');
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('RequestOptions accepts a transforming schema', async () => {
  const schema = type('string.numeric.parse');
  const options: RequestOptions<
    unknown,
    unknown,
    string,
    string,
    typeof schema
  > = {
    schema,
  };
  const fetch = createFetch({ fetch: async () => json('42') });

  const response = await fetch('http://x.test', options);

  expect(response.jsonData).toBe(42);

  expectTypeOf(response.jsonData).toEqualTypeOf<number | undefined>();
});

test('RequestOptions without type arguments gives `any` data', async () => {
  const options: RequestOptions = {
    transform: (data: { id: number }) => data.id,
  };
  const fetch = createFetch({ fetch: async () => json({ id: 1 }) });

  const response = await fetch('http://x.test', options);

  expect(response.jsonData).toBe(1);

  expectTypeOf(response.jsonData).toBeAny();
});

test('retry<T>() takes a function with parameters', async () => {
  const fn = retry<string>(async (value: string) => value);

  await expect(fn('ok')).resolves.toBe('ok');
});

test('retry() preserves parameter types', async () => {
  const fn = retry(async (value: string, count: number) => `${value}:${count}`);

  expectTypeOf(fn).toEqualTypeOf<
    (value: string, count: number) => Promise<string>
  >();

  await expect(fn('ok', 2)).resolves.toBe('ok:2');
});
