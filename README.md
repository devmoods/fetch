# @devmoods/fetch

> JSON-friendly wrapper around the Fetch API [Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API) with timeouts and automatic retries

```bash
npm install @devmoods/fetch
```

## Features

- Assume JSON responses and always make it available as `response.jsonData` - no need to `await response.json()`
- Create `fetch` instances with pre-configured options and root URLs.
- Throw a `HttpError` when `status < 200` or `status >= 400` (containing `error.response`)
- Timeouts
- Automatic retries with configurable behaviour
- Request and Response interceptors
- Attach `X-Request-ID` to all requests. Retried requests have the same ID

## Examples

### Setup a `fetch` instance

```typescript
import { createFetch, TimeoutError } from '@devmoods/fetch';

const fetch = createFetch({
  getRootUrl: () => 'http://localhost:3000/api',
  timeout: 1000,
  retryOn: error => error instanceof TimeoutError,
});

fetch.intercept({
  request: request => console.log(request),
  response: response => console.log(response),
});
```

### Basic Usage

```typescript
async function main() {
  const response = await fetch('/users/1', { signal: controller.signal });
  console.log(response.jsonData);

  type User = Record<string, any>;

  await fetch<User[]>('/users', {
    timeout: 5000,
    credentials: 'include',
  });

  await fetch<User[]>('/users', {
    retryOn: error =>
      error instanceof TimeoutError || error.response.status === 503,
  });
}
```

### [AbortController](https://developer.mozilla.org/en-US/docs/Web/API/AbortController)

```typescript
const controller = new AbortController();

fetch('/users', {
  signal: controller.signal,
}).then(response => console.log(response.jsonData));

const button = document.createElement('button');
button.addEventListener('click', () => controller.abort());
button.innerHTML = 'Abort';
document.body.appendChild(button);
```

### React

```jsx
import useAbortablePromise from 'use-abortable-promise';
import { createFetch } from '@devmoods/fetch';

const fetch = createFetch({
  getRootUrl: () => 'https://localhost:3000',
  timeout: 10000,
});

function App() {
  const [{ data, loading, error }, abort] = useAbortablePromise(
    async signal => fetch('/users', { signal }),
    []
  );

  return (
    <>
      <pre>{JSON.stringify({ data, loading, error }, null, 2)}</pre>
      <button onClick={abort}>Abort</button>
    </>
  );
}
```

### Advanced `RetryOn` creator

Use the exported `createRetryOn` to create functions you can pass to `retryOn`. This utility makes it easy to limit amount of attempts, determine what errors to retry and setting a backoff strategy (e.g. linear or exponential).

```ts
import {
  createFetch,
  createRetryOn,
  TimeoutError,
  HttpError,
} from '@devmoods/fetch';

const fetch = createFetch({
  getRootUrl: () => 'http://localhost:3000/api',
  timeout: 20000,
  retryOn: () =>
    createRetryOn({
      max: 5,
      isRetriable: error =>
        error instanceof HttpError
          ? error.response.status === 503
          : error instanceof TimeoutError,
      getDelay: n => 500 * n,
    }),
});
```

## License

MIT
