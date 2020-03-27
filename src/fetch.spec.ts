import 'isomorphic-fetch';
import fetchMock from 'fetch-mock';
import { createFetch } from './fetch';

const fetch = createFetch({
  getRootUrl: () => '',
});

beforeEach(() => fetchMock.reset());

it('should parse JSON', async () => {
  fetchMock.getOnce('/api', {
    status: 200,
    body: { message: 'Hello World' },
  });

  const response = await fetch('/api');
  expect(response.jsonData).toEqual({ message: 'Hello World' });
});

it('should parse JSON for error responses', () => {
  fetchMock.getOnce('/api', {
    status: 401,
    body: { message: 'You must login' },
  });

  return fetch('/api').then(null, error => {
    expect(error.response.status).toEqual(401);
    expect(error.response.jsonData).toEqual({ message: 'You must login' });
  });
});
