import { type StandardSchemaV1 } from '@standard-schema/spec';

export type RetryOn = (error: Error) => Promise<boolean> | boolean;

export type FetchImpl = typeof fetch;

/**
 * Options
 */
export interface RequestOptions<
  TRequestData = any,
  TTransformedRequestData = TRequestData,
  TResponseData = any,
  TTransformedResponseData = TResponseData,
  TSchema extends StandardSchemaV1<TTransformedResponseData> = any,
> extends RequestInit {
  fetch?: FetchImpl;

  /**
   * Number of ms to wait before throwing a `TimeoutError`
   *
   * `0` means disable timeout and wait forever.
   */
  timeout?: number;

  /**
   * Function to determine wheter a request should
   * be retried given an `Error` object.
   */
  retryOn?: RetryOn;

  /**
   * Set json headers, on by default.
   */
  json?: boolean;

  /**
   * Schema to validate the response against.
   */
  schema?: TSchema;

  /**
   * Transform the response data into something else.
   *
   * This will be run *before* `schema` validation.
   */
  transform?:
    | ((data: TResponseData) => TTransformedResponseData)
    | {
        // Will possibly be added in the future.
        request?: never;
        response?: (data: TResponseData) => TTransformedResponseData;
      };
}

/**
 * Response object with additional properties
 */
export interface HttpResponse<T> extends Response {
  jsonData?: T;
}

/**
 * An Interceptor is a pair of functions receives
 * the `Request` and `Response` object respectivelyl.
 *
 * Typical use cases is to add `Authorization` header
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
 * on a per-request basis by the the options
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
  retryOn?: () => RetryOn;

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

const _defaultRetryOn = () =>
  createRetryOn({
    max: 5,
    isRetriable: (error) =>
      error instanceof HttpError
        ? error.response.status === 503
        : error instanceof TimeoutError,
    getDelay: (n) => 500 * n,
  });

const _defaultGetRequestId = () => {
  return globalThis.crypto.randomUUID();
};

/**
 * Create a wrapper around `window.fetch()` with some
 * nice additions such as timeouts, automatic retrying and
 * interceptors.
 */
export function createFetch({
  fetch: defaultFetch = fetch,
  getRootUrl = () => '',
  timeout: defaultTimeout = 0,
  retryOn: defaultRetryOn = _defaultRetryOn,
  headers: defaultHeaders = {},
  requestIdHeaderName = 'X-Request-ID',
  getRequestId = _defaultGetRequestId,
  json: defaultUseJson = true,
  transform: defaultTransform = (data) => data,
  ...defaultOptions
}: FetchClientOptions = {}) {
  const interceptors: FetchInterceptor[] = [];

  async function fetchJson<
    TResponseData,
    TRequestData = any,
    TTransformedResponseData = TResponseData,
    TTransformedRequestData = TRequestData,
    TSchema extends StandardSchemaV1<TTransformedResponseData, any> =
      StandardSchemaV1<TTransformedResponseData>,
  >(
    url: string,
    options: RequestOptions<
      TRequestData,
      TTransformedRequestData,
      TResponseData,
      TTransformedResponseData,
      TSchema
    > = {},
  ) {
    const useJson = options.json ?? defaultUseJson;
    const transform = options.transform ?? defaultTransform;
    const rootUrl = await getRootUrl(url);
    const fetch = options.fetch ?? defaultFetch;

    const requestId = getRequestId();

    const createRequest = async (requestId: string) => {
      const headers = new Headers();
      headers.set(requestIdHeaderName, requestId);

      if (useJson) {
        headers.set('Accept', 'application/json');
        if (options.method !== 'GET' && typeof options.body === 'string') {
          headers.set('Content-Type', 'application/json');
        }
      }

      for (const [key, value] of Object.entries({
        ...defaultHeaders,
        ...options.headers,
      })) {
        headers.set(key, value);
      }

      const request = new Request(`${rootUrl}${url}`, {
        credentials: 'include',
        ...defaultOptions,
        ...options,
        headers,
      });

      return request;
    };

    const retryOn = options.retryOn || defaultRetryOn();

    return retry(async () => {
      /* c8 ignore start */
      const timeoutMs = options.timeout ?? defaultTimeout ?? 0;
      /* c8 ignore end */

      const request = await createRequest(requestId);

      const execute = async () => {
        for (const interceptor of interceptors) {
          if (interceptor.request) {
            await interceptor.request(request);
          }
        }

        if (!timeoutMs) {
          return fetch(request);
        }

        return withTimeout(fetch(request), timeoutMs);
      };

      const response: HttpResponse<StandardSchemaV1.InferOutput<TSchema>> =
        await execute();

      const jsonData = useJson
        ? await response
            .clone()
            .json()
            .then(
              (json: TResponseData) => {
                const transformed =
                  typeof transform === 'function'
                    ? transform(json)
                    : transform.response
                      ? transform.response(json)
                      : json;

                return options.schema
                  ? standardValidate(options.schema, transformed)
                  : transformed;
              },
              /* c8 ignore next */
              () => undefined,
            )
        : undefined;

      response.jsonData = jsonData;

      for (const interceptor of interceptors) {
        if (interceptor.response) {
          await interceptor.response(response);
        }
      }

      if (response.status < 200 || response.status >= 400) {
        throw new HttpError(response);
      }

      return response;
    }, retryOn)();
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

export class HttpError<TData> extends Error {
  response: HttpResponse<TData>;

  constructor(response: Response) {
    const message = `${response.status} ${response.statusText} at ${response.url}`;
    super(message);
    this.name = this.constructor.name;
    this.response = response;
  }
}

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class ValidationError<TData = any> extends Error {
  issues: readonly StandardSchemaV1.Issue[];
  data: TData;

  constructor(result: StandardSchemaV1.FailureResult, data: TData) {
    super('Validation error');
    this.name = this.constructor.name;
    this.issues = result.issues;
    this.data = data;
  }
}

export interface RetryOnOptions {
  max: number;
  isRetriable: (error: Error) => boolean;
  getDelay: (attempts: number) => number;
}

export function createRetryOn({
  max,
  isRetriable,
  getDelay,
}: RetryOnOptions): RetryOn {
  let attempts = 0;
  return async function retryOn(error) {
    attempts++;
    const shouldRetry = isRetriable(error) && attempts < max;
    if (!shouldRetry) {
      return false;
    }
    await delay(getDelay(attempts));
    return true;
  };
}

export function timeout(ms = 1000) {
  let timeoutId: ReturnType<typeof setTimeout>;
  return {
    start(): Promise<never> {
      return new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new TimeoutError('Timeout'));
        }, ms);
      });
    },
    clear() {
      clearTimeout(timeoutId);
    },
  };
}

/**
 * Reject a promise after a given number of milliseconds.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number) {
  const { start, clear } = timeout(ms);
  return Promise.race([start(), promise]).finally(clear);
}

/**
 * Sleep for a given number of milliseconds.
 */
export function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry the given function until `shouldRetry` returns false.
 */
export function retry<T>(
  fn: (...args: any[]) => Promise<T>,
  shouldRetry: (error: Error) => Promise<boolean> | boolean = () => true,
) {
  const execute: typeof fn = async (...args) => {
    try {
      return await fn(...args);
    } catch (error: any) {
      if (await shouldRetry(error)) {
        return execute(...args);
      }

      throw error;
    }
  };

  return execute;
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
