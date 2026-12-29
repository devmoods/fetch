import { type StandardSchemaV1 } from '@standard-schema/spec';

import { type SnakeToCamelCase } from './casing';

// Longer delays overflow in `setTimeout`, and fire at once.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export type RetryOn = (error: Error) => Promise<boolean> | boolean;

export type FetchImpl = typeof fetch;

/**
 * A sync or async transform.
 */
type Transform<TData, TResult> = (
  data: TData,
) => TResult | PromiseLike<TResult>;

/**
 * Options
 */
export interface RequestOptions<
  TRequestData = unknown,
  // Not used, but removing it would break explicit type arguments.
  // oxlint-disable-next-line no-unused-vars
  TTransformedRequestData = TRequestData,
  // `transform` can take any type when no type arguments are given.
  // oxlint-disable-next-line typescript/no-explicit-any
  TResponseData = any,
  TTransformedResponseData = TResponseData,
  // `any` as default gives `jsonData` the type `any`, not `unknown`.
  // oxlint-disable-next-line typescript/no-explicit-any
  TSchema extends StandardSchemaV1<TTransformedResponseData, unknown> = any,
> extends RequestInit {
  fetch?: FetchImpl;

  /**
   * Number of ms to wait before throwing a `TimeoutError`
   *
   * `0` means disable timeout and wait forever.
   */
  timeout?: number;

  /**
   * Function to determine whether a request should
   * be retried given an `Error` object.
   */
  retryOn?: RetryOn;

  /**
   * Set json headers, on by default.
   */
  json?: boolean;

  /**
   * Schema to validate the response against.
   *
   * A success response with a body that is not JSON is rejected. An empty
   * body is not validated.
   */
  schema?: TSchema;

  /**
   * Transform the response data into something else.
   *
   * This will be run *before* `schema` validation. A promise is awaited.
   */
  transform?:
    | Transform<TResponseData, TTransformedResponseData>
    | {
        // Will possibly be added in the future.
        request?: never;
        response?: Transform<TResponseData, TTransformedResponseData>;
      };
}

/**
 * Response object with additional properties
 */
export interface HttpResponse<T> extends Response {
  jsonData?: T;
}

/**
 * An Interceptor is a pair of functions that receive
 * the `Request` and `Response` object respectively.
 *
 * Typical use cases are to add an `Authorization` header
 * or logging.
 */
export interface FetchInterceptor {
  request?: (request: Request) => Promise<void> | void;
  response?: (response: HttpResponse<unknown>) => Promise<void> | void;
}

/**
 * Options to pass to `createFetch`.
 *
 * Any `RequestOption` set here can be overridden
 * on a per-request basis by the options
 * given to `fetch`.
 */
export interface FetchClientOptions extends Omit<
  RequestOptions,
  'retryOn' | 'schema'
> {
  /**
   * Get the rootUrl for each request.
   */
  getRootUrl?: (input: string) => Promise<string> | string;

  /**
   * Factory for RetryOn function
   */
  retryOn?: (signal?: AbortSignal) => RetryOn;

  /**
   * Default `X-Request-ID`
   */
  requestIdHeaderName?: string;

  /**
   * Function used to retrieve a unique request id
   */
  getRequestId?: () => string;

  /**
   * Add JSON headers and parse responses automatically.
   */
  json?: boolean;
}

// In Node.js an abort does not reach the fetch after the `Request` is garbage
// collected, so keep the request as long as the body.
const requestOfBody = new WeakMap<ReadableStream, Request>();

// Some older runtimes do not set `signal.reason`, so keep the `TimeoutError` of
// a signal here too.
const timeoutErrors = new WeakMap<AbortSignal, TimeoutError>();

// The signal that may have aborted a signal.
const parentSignals = new WeakMap<AbortSignal, AbortSignal>();

const _defaultRetryOn = (signal?: AbortSignal | null) =>
  createRetryOn({
    max: 5,
    isRetriable: (error) =>
      error instanceof HttpError
        ? error.response.status === 503
        : error instanceof TimeoutError,
    getDelay: (n) => 500 * n,
    signal,
  });

const _defaultGetRequestId = () => {
  if (typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/**
 * Create a wrapper around `window.fetch()` with some
 * nice additions such as timeouts, automatic retrying and
 * interceptors.
 */
export function createFetch({
  fetch: defaultFetch,
  getRootUrl = () => '',
  timeout: defaultTimeout = 0,
  retryOn: defaultRetryOn = _defaultRetryOn,
  headers: defaultHeaders = {},
  requestIdHeaderName = 'X-Request-ID',
  getRequestId = _defaultGetRequestId,
  json: defaultUseJson = true,
  transform: defaultTransform = (data) => data,
  ...rawDefaultOptions
}: FetchClientOptions = {}) {
  const defaultOptions = omitUndefined(rawDefaultOptions);
  const interceptors: FetchInterceptor[] = [];

  function fetchJson<
    TResponseData,
    TRequestData = unknown,
    TTransformedResponseData = TResponseData,
    TTransformedRequestData = TRequestData,
    TSchema extends StandardSchemaV1<TTransformedResponseData, unknown> =
      StandardSchemaV1<TTransformedResponseData>,
  >(
    url: string,
    options?: RequestOptions<
      TRequestData,
      TTransformedRequestData,
      TResponseData,
      TTransformedResponseData,
      TSchema
    >,
  ): Promise<HttpResponse<StandardSchemaV1.InferOutput<TSchema>>>;

  // When only `TResponseData` is given, TypeScript does not infer the result of
  // `transform`. This makes `fetch<Raw>(url, { transform: snakeToCamelCase })`
  // compile.
  function fetchJson<
    TResponseData,
    TRequestData = unknown,
    TTransformedResponseData = SnakeToCamelCase<TResponseData>,
    TTransformedRequestData = TRequestData,
    TSchema extends StandardSchemaV1<TTransformedResponseData, unknown> =
      StandardSchemaV1<TTransformedResponseData>,
  >(
    url: string,
    options?: RequestOptions<
      TRequestData,
      TTransformedRequestData,
      TResponseData,
      TTransformedResponseData,
      TSchema
    >,
  ): Promise<HttpResponse<StandardSchemaV1.InferOutput<TSchema>>>;

  async function fetchJson<TSchema extends StandardSchemaV1>(
    url: string,
    options: RequestOptions<unknown, unknown, unknown, unknown, TSchema> = {},
  ) {
    type TResponse = HttpResponse<StandardSchemaV1.InferOutput<TSchema>>;
    interface Result {
      response: TResponse;
      text?: string;
    }

    const useJson = options.json ?? defaultUseJson;
    const transform = options.transform ?? defaultTransform;
    const rootUrl = await getRootUrl(url);
    const customFetch = options.fetch ?? defaultFetch;

    const requestId = getRequestId();

    const createRequest = (signal: AbortSignal) => {
      const headers = new Headers();
      headers.set(requestIdHeaderName, requestId);

      if (useJson) {
        headers.set('Accept', 'application/json');
        if (method !== 'GET' && typeof body === 'string') {
          headers.set('Content-Type', 'application/json');
        }
      }

      for (const init of [defaultHeaders, options.headers]) {
        new Headers(init ?? {}).forEach((value, key) => {
          headers.set(key, value);
        });
      }

      return new Request(`${rootUrl}${url}`, {
        credentials: 'include',
        ...defaultOptions,
        ...omitUndefined(options),
        headers,
        signal,
      });
    };

    const requestSignal =
      (options.signal === undefined ? defaultOptions.signal : options.signal) ??
      undefined;

    const retryOn = options.retryOn ?? defaultRetryOn(requestSignal);

    const method = options.method ?? defaultOptions.method ?? 'GET';
    const body =
      options.body === undefined ? defaultOptions.body : options.body;
    const isSafeMethod = /^(get|head)$/i.test(method);
    let isAnswered = false;

    const shouldRetry: RetryOn = (error) => {
      // A stream can only be sent once, an aborted request must stop, and
      // the server must not get e.g. a POST again that it has handled.
      if (isStream(body) || requestSignal?.aborted || isAnswered) {
        return false;
      }

      return withTimeout(async () => retryOn(error), 0, {
        signal: requestSignal,
      });
    };

    return retry(async () => {
      /* c8 ignore start */
      const timeoutMs = options.timeout ?? defaultTimeout ?? 0;
      /* c8 ignore end */

      // Set when the status is known, but the body is not read yet.
      let answer: TResponse | undefined;

      const execute = async (signal: AbortSignal): Promise<Result> => {
        const request = createRequest(signal);

        // Keep the request while it is in flight. See `requestOfBody`.
        const keepRequest = () => request;
        signal.addEventListener('abort', keepRequest);

        try {
          return await send(request);
        } finally {
          signal.removeEventListener('abort', keepRequest);
        }
      };

      const send = async (request: Request) => {
        for (const interceptor of [...interceptors]) {
          if (interceptor.request) {
            await interceptor.request(request);
          }
        }

        const response: TResponse = await (customFetch
          ? customFetch(request)
          : globalThis.fetch(request));

        if (response.body) {
          requestOfBody.set(response.body, request);
        }

        if (!useJson) {
          return { response };
        }

        answer = response;
        return { response, text: await response.clone().text() };
      };

      const { response, text } = await withTimeout(execute, timeoutMs, {
        signal: requestSignal,
      }).catch((error): Result => {
        // The body could not be read.
        if (answer && !requestSignal?.aborted) {
          // The status is enough to know that the request failed.
          if (!isSuccess(answer)) {
            return { response: answer };
          }
          isAnswered = !isSafeMethod;
        }
        throw error;
      });

      if (isSuccess(response)) {
        isAnswered = !isSafeMethod;
      }

      const toJsonData = async (json: unknown) => {
        if (json === undefined) {
          // E.g. an HTML page from a proxy. An empty body is fine (204, `HEAD`).
          if (text && options.schema && isSuccess(response)) {
            throw new ValidationError(
              { issues: [{ message: 'The response is not JSON' }] },
              text,
            );
          }
          return undefined;
        }

        try {
          const transformed =
            typeof transform === 'function'
              ? await transform(json)
              : transform.response
                ? await transform.response(json)
                : json;

          // The schema describes the success response only.
          return options.schema && isSuccess(response)
            ? await standardValidate(options.schema, transformed)
            : transformed;
        } catch (error) {
          // Do not hide the `HttpError` if `transform` does not
          // support the error response.
          if (!isSuccess(response)) {
            return json;
          }
          throw error;
        }
      };

      response.jsonData = await toJsonData(parseJson(text));

      for (const interceptor of [...interceptors]) {
        if (interceptor.response) {
          await interceptor.response(response);
        }
      }

      if (!isSuccess(response)) {
        throw new HttpError(response);
      }

      return response;
    }, shouldRetry)();
  }

  fetchJson.intercept = (interceptor: FetchInterceptor) => {
    interceptors.push(interceptor);
    return () => {
      const index = interceptors.indexOf(interceptor);
      if (index >= 0) {
        interceptors.splice(index, 1);
      }
    };
  };

  return fetchJson;
}

/**
 * Get the reason of an aborted signal, also in runtimes without `signal.reason`.
 */
function getAbortReason(signal: AbortSignal): unknown {
  const parentSignal = parentSignals.get(signal);
  return (
    signal.reason ??
    timeoutErrors.get(signal) ??
    (parentSignal ? getAbortReason(parentSignal) : new Error('Aborted'))
  );
}

function isSuccess(response: Response) {
  return response.status >= 200 && response.status < 400;
}

/**
 * Remove keys that are `undefined`, so they do not override defaults in a spread.
 */
function omitUndefined<T extends object>(obj: T) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function isStream(body: unknown) {
  return typeof (body as ReadableStream | null)?.getReader === 'function';
}

/**
 * Parse JSON, or return `undefined` if the text is not JSON.
 */
function parseJson(text: string | undefined): unknown {
  if (text === undefined) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// `any`, so `error.response.jsonData` can be read without a type argument.
// oxlint-disable-next-line typescript/no-explicit-any
export class HttpError<TData = any> extends Error {
  response: HttpResponse<TData>;

  constructor(response: Response) {
    const message = `${response.status} ${response.statusText} at ${response.url}`;
    super(message);
    this.name = 'HttpError';
    this.response = response;
  }
}

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

// `any`, so `error.data` can be read without a type argument.
// oxlint-disable-next-line typescript/no-explicit-any
export class ValidationError<TData = any> extends Error {
  issues: readonly StandardSchemaV1.Issue[];
  data: TData;

  constructor(result: StandardSchemaV1.FailureResult, data: TData) {
    super('Validation error');
    this.name = 'ValidationError';
    this.issues = result.issues;
    this.data = data;
  }
}

export interface RetryOnOptions {
  max: number;
  isRetriable: (error: Error) => boolean;
  getDelay: (attempts: number) => number;
  signal?: AbortSignal | null;
}

export function createRetryOn({
  max,
  isRetriable,
  getDelay,
  signal,
}: RetryOnOptions): RetryOn {
  let attempts = 0;
  return async function retryOn(error) {
    attempts++;
    const shouldRetry = isRetriable(error) && attempts < max;
    if (!shouldRetry) {
      return false;
    }
    await delay(getDelay(attempts), { signal });
    return true;
  };
}

export function timeout(ms = 1000, options: { signal?: AbortSignal } = {}) {
  const controller = new AbortController();
  const { signal } = options;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  if (signal) {
    parentSignals.set(controller.signal, signal);
  }

  const clear = () => {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
      timeoutId = undefined;
    }
    if (onAbort) {
      controller.signal.removeEventListener('abort', onAbort);
      onAbort = undefined;
    }
    signal?.removeEventListener('abort', abort);
  };

  const abort = () => {
    controller.abort(signal?.reason);
    clear();
  };

  const listen = () => {
    if (signal?.aborted) {
      controller.abort(signal.reason);
    } else {
      signal?.addEventListener('abort', abort, { once: true });
    }
  };

  listen();

  return {
    signal: controller.signal,
    start(): Promise<never> {
      // `clear` removes the listener, so add it again.
      listen();

      return new Promise<never>((_, reject) => {
        onAbort = () => reject(getAbortReason(controller.signal));

        if (controller.signal.aborted) {
          onAbort();
          return;
        }

        controller.signal.addEventListener('abort', onAbort, { once: true });

        timeoutId = setTimeout(
          () => {
            timeoutId = undefined;
            signal?.removeEventListener('abort', abort);
            const error = new TimeoutError('Timeout');
            timeoutErrors.set(controller.signal, error);
            controller.abort(error);
          },
          Math.min(ms, MAX_TIMEOUT_MS),
        );
      }).finally(clear);
    },
    clear,
  };
}

/**
 * Settle with `fn`, or reject with the reason of the signal if it is aborted first.
 */
async function raceAbort<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
) {
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(getAbortReason(signal));
  });

  try {
    const promise = fn(signal);

    // Listen after `fn` is called, so `fn` can reject first with its own error.
    signal.addEventListener('abort', onAbort);
    if (signal.aborted) {
      onAbort();
    }

    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Reject a promise after a given number of milliseconds, or when
 * `options.signal` is aborted.
 *
 * The signal given to `fn` is aborted too, so `fn` can stop its work,
 * but `withTimeout` does not wait for it.
 *
 * `ms <= 0` and `Infinity` mean no time limit.
 */
export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  options: { signal?: AbortSignal } = {},
) {
  const parentSignal = options.signal;

  if (parentSignal?.aborted) {
    throw getAbortReason(parentSignal);
  }

  if (ms <= 0 || !Number.isFinite(ms)) {
    return parentSignal
      ? raceAbort(fn, parentSignal)
      : fn(new AbortController().signal);
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(
    () => {
      const error = new TimeoutError(`Timed out after ${ms} ms`);
      timeoutErrors.set(signal, error);
      timeoutController.abort(error);
    },
    Math.min(ms, MAX_TIMEOUT_MS),
  );
  let signal = timeoutController.signal;
  const forwardAbort = () => timeoutController.abort(parentSignal!.reason);

  if (parentSignal) {
    // Some older runtimes do not have `AbortSignal.any`. The fallback listener
    // is removed when `fn` settles, so a later abort does not reach `signal`,
    // e.g. while a body is streamed with `json: false`.
    if (typeof AbortSignal.any === 'function') {
      signal = AbortSignal.any([parentSignal, signal]);
    } else {
      parentSignal.addEventListener('abort', forwardAbort);
    }
    parentSignals.set(signal, parentSignal);
  }

  try {
    return await raceAbort(fn, signal);
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Sleep for a given number of milliseconds.
 */
export function delay(
  ms: number,
  options: { signal?: AbortSignal | null } = {},
) {
  const { signal } = options;

  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(getAbortReason(signal));
      return;
    }

    const timeoutId = setTimeout(
      () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.min(ms, MAX_TIMEOUT_MS),
    );

    const onAbort = () => {
      clearTimeout(timeoutId);
      signal!.removeEventListener('abort', onAbort);
      reject(getAbortReason(signal!));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Retry the given function until `shouldRetry` returns false.
 */
// `any[]` as default, so `retry<T>(fn)` takes an `fn` with parameters.
// oxlint-disable-next-line typescript/no-explicit-any
export function retry<T, TArgs extends unknown[] = any[]>(
  fn: (...args: TArgs) => Promise<T>,
  shouldRetry: (error: Error) => Promise<boolean> | boolean = () => true,
) {
  return async (...args: TArgs): Promise<T> => {
    while (true) {
      try {
        return await fn(...args);
      } catch (error) {
        if (!(await shouldRetry(error as Error))) {
          throw error;
        }
      }
    }
  };
}

/**
 * Validate the input data against a standard schema. E.g. arktype.
 */
export async function standardValidate<T extends StandardSchemaV1>(
  schema: T,
  input: StandardSchemaV1.InferInput<T>,
): Promise<StandardSchemaV1.InferOutput<T>> {
  let result = schema['~standard'].validate(input);

  /* c8 ignore start */
  if (result instanceof Promise) {
    result = await result;
  }
  /* c8 ignore end */

  if (result.issues) {
    throw new ValidationError(result, input);
  }

  return result.value;
}
