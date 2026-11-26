# @devmoods/fetch

Feature-rich and type-safe [Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API) wrapper with retries, timeouts, interceptors, and schema validation.

```bash
pnpm install @devmoods/fetch
```

## Features

- Auto-parse JSON responses into `response.jsonData` (no manual `await response.json()`)
- Create reusable `fetch` clients with shared defaults
- Infer response types from generics or [Standard Schema](https://github.com/standard-schema/standard-schema)
- Throw `HttpError` for non-success responses (`status < 200` or `status >= 400`)
- Request timeouts and configurable retry behavior
- Request/response interceptors
- Automatic request IDs (`X-Request-ID`) preserved across retries
- Built-in `snake_case` / `camelCase` transformers
- AbortSignal support across requests, retries, and timing helpers

## Quick Start

```typescript
import {
  HttpError,
  TimeoutError,
  createFetch,
  createRetryOn,
} from '@devmoods/fetch';

const fetch = createFetch({
  getRootUrl: () => 'http://localhost:3000/api',
  timeout: 2_000,
  retryOn: (signal) =>
    createRetryOn({
      max: 3,
      isRetriable: (error) =>
        error instanceof TimeoutError ||
        (error instanceof HttpError && error.response.status === 503),
      getDelay: (attempt) => attempt * 500,
      signal,
    }),
});

type User = { id: string; firstName: string };

const response = await fetch<User>('/users/1');
console.log(response.jsonData?.firstName);
```

## Interceptors

```typescript
fetch.intercept({
  request: (request) => {
    console.log('Request:', request.method, request.url);
  },
  response: (response) => {
    console.log('Response:', response.status, response.url);
  },
});
```

`fetch.intercept(...)` returns an unsubscribe function you can call to remove the interceptor.

With JSON parsing on, use `response.jsonData` in response interceptors. Do not read the body of an error response there. The body can be broken, and then the read hides the `HttpError` or hangs.

## Per-request Overrides

You can override client defaults for each request:

```typescript
await fetch('/users', {
  method: 'POST',
  body: JSON.stringify({ firstName: 'Ada' }),
  timeout: 5_000,
  credentials: 'include',
  retryOn: () => false,
});
```

`undefined` uses the client default. To send a request without the default body, use `body: null`.

## Transforms

Useful when your API returns `snake_case` but your app uses `camelCase`.
Only response transforms are supported at the moment.

```typescript
import { createFetch, snakeToCamelCase } from '@devmoods/fetch';

const fetch = createFetch({
  transform: snakeToCamelCase,
});

const response = await fetch('/users');
console.log(response.jsonData);
```

A transform can be async. A per-request transform also gives `jsonData` its awaited type.

You can also provide a per-request transform:

```typescript
await fetch('/users', {
  transform: {
    response: snakeToCamelCase,
  },
});
```

With `snakeToCamelCase`, the generic can be the raw type or the result type:

```typescript
type RawUser = { first_name: string };

const response = await fetch<RawUser>('/users/1', {
  transform: snakeToCamelCase,
});

response.jsonData; // typed as { firstName: string }
```

If all `snake_case` keys of the raw type are optional, pass the options inline and without `any` values. Otherwise the result can be typed as the raw type. Or skip the generic and use `transform: (user: RawUser) => snakeToCamelCase(user)`.

For other transforms, skip the generic and type the argument:

```typescript
const response = await fetch('/users/1', {
  transform: (user: RawUser) => ({ name: user.first_name }),
});

response.jsonData; // typed as { name: string }
```

## Schema Validation (Standard Schema)

Validation runs on success responses, after transform, using any Standard Schema compatible library (for example [ArkType](https://arktype.io/) or [Zod](https://zod.dev/)).

```typescript
import { type } from 'arktype';

const userSchema = type({ id: 'string', firstName: 'string' });

const response = await fetch('/users/1', {
  schema: userSchema,
});

response.jsonData; // typed as { id: string; firstName: string }
```

A body that is not JSON, like an HTML page from a proxy, rejects with `ValidationError`. The text of the body is in `error.data`. Only `GET` and `HEAD` can be retried after this. An empty body (204, 304, `HEAD`) is not validated, and `response.jsonData` is `undefined`.

## Retries with `createRetryOn`

`createRetryOn` helps define:

- max attempts
- which errors are retriable
- retry delay strategy (linear, exponential, etc.)

```typescript
import {
  HttpError,
  TimeoutError,
  createFetch,
  createRetryOn,
} from '@devmoods/fetch';

const fetch = createFetch({
  timeout: 2_000,
  retryOn: (signal) =>
    createRetryOn({
      max: 5,
      isRetriable: (error) =>
        error instanceof TimeoutError ||
        (error instanceof HttpError && error.response.status === 503),
      getDelay: (attempt) => attempt * 500,
      signal,
    }),
});
```

A `createRetryOn` instance keeps its count. If two requests share one, the first can use all the tries and the second gets one. Create a new one for each request, like the function above does. This also goes for a per-request `retryOn`:

```typescript
// Wrong: both requests share one count
const retryOn = createRetryOn({ max: 3, isRetriable, getDelay });
await fetch('/a', { retryOn });
await fetch('/b', { retryOn }); // gets 1 try

// Right: one instance per request
await fetch('/a', {
  retryOn: createRetryOn({ max: 3, isRetriable, getDelay }),
});
```

Once a success status has arrived, only `GET` and `HEAD` can be retried — even with a custom `retryOn` (for example if reading the body, transforming, schema validation, or a response interceptor fails).

## Custom `fetch`

Use the `fetch` option to give your own `fetch`, for example a mock in tests:

```typescript
const fetch = createFetch({ fetch: myFetch });
```

- It is called with a global `Request`, so it must accept one. `fetch` from the `undici` package and `node-fetch` 2 throw on it. In Node.js, use the global `fetch`.
- Only standard `RequestInit` fields can be counted on. Other fields, like `next` in Next.js, are not on the `Request` that `fetch` gets.

## Signal Usage

Abort signals work with:

- request cancellation (`fetch('/path', { signal })`)
- retry delay cancellation (`createRetryOn(...)`)
- helper utilities (`withTimeout`, `delay`, `timeout`)

### Cancel an in-flight request

```typescript
const controller = new AbortController();

const promise = fetch('/users/1', { signal: controller.signal });

controller.abort(new Error('User navigated away'));
await promise; // rejects with the abort reason
```

In older runtimes without `AbortSignal.any`, an abort does not stop a body you stream with `json: false` if the request has a timeout. Set `timeout: 0` for streams there.

### Cancel retries from the same signal

When you pass `signal` to a request, retries stop immediately when the signal aborts, also with a custom `retryOn`. Requests with a stream body are never retried.

```typescript
const controller = new AbortController();

const request = fetch('/unstable-endpoint', {
  signal: controller.signal,
});

setTimeout(() => controller.abort(new Error('Cancelled by UI')), 750);
await request;
```

### Use signal-aware helper utilities

```typescript
import { delay, withTimeout } from '@devmoods/fetch';

const controller = new AbortController();

await delay(1_000, { signal: controller.signal }); // rejects if aborted

await withTimeout(
  async (signal) => {
    // pass signal to nested operations
    await delay(200, { signal });
    return 'ok';
  },
  500,
  { signal: controller.signal },
);
```

`withTimeout` rejects with `TimeoutError` when the time is out, or with the abort reason when `signal` is aborted, also when the function ignores its `signal`. It does not wait for the function to clean up. Use the `signal` to stop the work, or it continues in the background. A limit of `0` or `Infinity` means no time limit.

## Errors

- `HttpError`: response status is outside expected success range
- `TimeoutError`: request timed out. With JSON parsing on, the time limit includes reading the body. Once a success status has arrived, only `GET` and `HEAD` can be retried
- `ValidationError`: schema validation failed, or the response is not JSON when a schema is given

## License

MIT
