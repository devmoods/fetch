import 'isomorphic-fetch';

import { beforeEach, expect, test } from 'vitest';
import { createFetch, createRetryOn } from './fetch';

import fetchMock from 'fetch-mock';

const getRequestId = () => 'test';

const fetch = createFetch({
  getRootUrl: () => '',
  retryOn: () => () => false,
  getRequestId,
});

beforeEach(() => {
  fetchMock.reset();
});

test('should parse JSON', async () => {
  fetchMock.getOnce('/api', {
    status: 200,
    body: { message: 'Hello World' },
  });

  const response = await fetch('/api');
  expect(response.jsonData).toEqual({ message: 'Hello World' });
});

test('should parse JSON for error responses', () => {
  fetchMock.getOnce('/api', {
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
    getRootUrl: () => '',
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
    getRootUrl: () => '',
    getRequestId,
  });

  mockDifferentResponses('/api', [503, 503, 503, 200]);

  return fetch('/api', { retryOn: () => false }).then(null, error => {
    expect(error.response.status).toEqual(503);
  });
});

function mockDifferentResponses(url: string, statusCodes: number[]) {
  let callCount = 0;
  return fetchMock.get(url, () => {
    const result = statusCodes[callCount % statusCodes.length];
    callCount++;
    return result;
  });
}
