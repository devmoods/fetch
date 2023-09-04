import 'isomorphic-fetch';

import fetchMock from 'fetch-mock';
import * as crypto from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';

import {
  HttpError,
  TimeoutError,
  createFetch,
  createRetryOn,
  delay,
  retry,
  timeout,
  withTimeout,
} from './fetch';

if (!globalThis.crypto) {
  // @ts-ignore
  globalThis.crypto = crypto;
}

Object.assign(fetchMock.config, {
  Headers: global.Headers,
  Request: global.Request,
  Response: global.Response,
  fetch: global.fetch,
});

const getRequestId = () => 'test';

const fetch = createFetch({
  getRootUrl: () => 'http://localhost',
  retryOn: () => () => false,
  getRequestId,
});

beforeEach(() => {
  fetchMock.reset();
});

test('should parse JSON', async () => {
  fetchMock.getOnce('http://localhost/api', {
    status: 200,
    body: { message: 'Hello World' },
  });

  const response = await fetch('/api');
  expect(response.jsonData).toEqual({ message: 'Hello World' });

  await expect(response.text()).resolves.toEqual(
    JSON.stringify({ message: 'Hello World' })
  );
});

test('no json', async () => {
  fetchMock.getOnce('http://localhost/api', {
    status: 200,
    body: { message: 'Hello World' },
  });

  const fetch = createFetch({ json: false });
  const response = await fetch('http://localhost/api');
});

test('should parse JSON for error responses', () => {
  fetchMock.getOnce('http://localhost/api', {
    status: 401,
    body: { message: 'You must login' },
  });

  return fetch('/api').then(null, error => {
    expect(error.response.status).toEqual(401);
    expect(error.response.jsonData).toEqual({ message: 'You must login' });
  });
});

test('retry on 503', async () => {
  const fetch = createFetch({
    getRootUrl: () => 'http://localhost',
    retryOn: () =>
      createRetryOn({
        max: 5,
        isRetriable: () => true,
        getDelay: n => 2 * n,
      }),
    getRequestId,
  });

  mockDifferentResponses('/api', [503, 503, 503, 200]);

  let response = await fetch('/api');
  expect(response.status).toEqual(200);

  response = await fetch('/api');
  expect(response.status).toEqual(200);

  response = await fetch('/api');
  expect(response.status).toEqual(200);
});

test(
  'retry on 503 until max',
  async () => {
    const fetch = createFetch({
      getRootUrl: () => 'http://localhost',
    });

    mockDifferentResponses('/api', [503, 503, 503, 503, 503, 200]);

    let _error = null;
    await fetch('/api').then(null, error => {
      _error = error;
    });

    expect(_error).toBeInstanceOf(HttpError);
  },
  { timeout: 20000 }
);

test('fetch timeout', async () => {
  fetchMock.get('http://localhost/api', { status: 200 }, { delay: 20 });

  const fetch = createFetch({
    getRootUrl: () => 'http://localhost',
    timeout: 10,
    retryOn: () => () => false,
  });

  await expect(fetch('/api')).rejects.toThrow('Timeout');
});

test('interceptors', async () => {
  fetchMock.get('http://localhost/api', {
    status: 200,
    body: { message: 'Hello World' },
  });

  const fetch = createFetch();

  const requestInterceptor = vi.fn();
  const responseInterceptor = vi.fn();

  const removeInterceptor = fetch.intercept({
    request: requestInterceptor,
    response: responseInterceptor,
  });

  let response = await fetch('http://localhost/api');
  expect(response.jsonData).toEqual({ message: 'Hello World' });

  expect(requestInterceptor).toHaveBeenCalled();
  expect(responseInterceptor).toHaveBeenCalledWith(response);

  requestInterceptor.mockClear();
  responseInterceptor.mockClear();

  removeInterceptor();

  response = await fetch('http://localhost/api');

  expect(requestInterceptor).not.toHaveBeenCalled();
  expect(responseInterceptor).not.toHaveBeenCalledWith(response);
});

function mockDifferentResponses(url: string, statusCodes: number[]) {
  let callCount = 0;
  return fetchMock.get(`http://localhost${url}`, () => {
    const result = statusCodes[callCount % statusCodes.length];
    callCount++;
    return result;
  });
}

test('retry()', async () => {
  let i = 0;

  await retry(async () => {
    if (i++ < 5) {
      throw new Error();
    }
  });

  expect(i).toEqual(6);
});

test('TimeoutError', () => {
  try {
    throw new TimeoutError('test');
  } catch (error: any) {
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error.name).toEqual('TimeoutError');
  }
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

test('timeout()', async () => {
  const { start, clear } = timeout(100);

  const result = await Promise.race([
    start(),
    delay(40).then(() => 'ok'),
  ]).finally(clear);

  expect(result).toEqual('ok');

  await expect(
    Promise.race([start(), delay(400).then(() => 'ok')]).finally(clear)
  ).rejects.toThrow(TimeoutError);
});

test('withTimeout', async () => {
  await expect(withTimeout(delay(200), 100)).rejects.toThrow(TimeoutError);
  await expect(withTimeout(delay(200), 300)).resolves.toEqual(undefined);
});
