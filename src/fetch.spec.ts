import 'isomorphic-fetch';

import { beforeEach, expect, test } from 'vitest';
import { createFetch, createRetryOn, retry } from './fetch';

import fetchMock from 'fetch-mock';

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

test('disable retry on 503', async () => {
  const fetch = createFetch({
    getRootUrl: () => 'http://localhost',
    getRequestId,
  });

  mockDifferentResponses('/api', [503, 503, 503, 200]);

  return fetch('/api', { retryOn: () => false }).then(null, error => {
    expect(error.response.status).toEqual(503);
  });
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
