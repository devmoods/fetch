import * as crypto from 'node:crypto';
import EventEmitter from 'node:events';
import { IncomingMessage, createServer } from 'node:http';
import { expect, expectTypeOf, test, vi } from 'vitest';
import { type } from 'arktype';
import {
  HttpError,
  TimeoutError,
  ValidationError,
  createFetch,
  createRetryOn,
  delay,
  retry,
  timeout,
  withTimeout,
} from './fetch';
import { snakeToCamelCase } from './casing';

if (!globalThis.crypto) {
  // @ts-ignore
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
    const chunks: any[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const data = Buffer.concat(chunks).toString('utf-8');
      let body;
      try {
        body = JSON.parse(data || '{}');
      } catch (error) {
        body = data;
      }
      const [statusCode, response] = await endpoint(req, body);
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  });

  server.listen(0);
  await EventEmitter.once(server, 'listening');
  const { port } = server.address() as any;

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
  return async (req: IncomingMessage, body) => {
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
  } catch (error: any) {
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.name).toEqual('TimeoutError');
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
  const { port } = server.address() as any;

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
