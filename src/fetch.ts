import { nanoid } from 'nanoid';

/**
 * Options
 */
export type RequestOptions = RequestInit & {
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
  retryOn?: (error: Error) => Promise<boolean> | boolean;
};

/**
 * Response object with additional properties
 */
interface HttpResponse<T> extends Response {
  jsonData?: T;
}

/**
 * An Interceptor is a pair of functions receives
 * the `Request` and `Response` object respectivelyl.
 *
 * Typical use cases is to add `Authorization` header
 * or logging.
 */
type FetchInterceptor = {
  request?: (request: Request) => Promise<void>;
  response?: (response: Response) => Promise<void>;
};

/**
 * Options to pass to `createFetch`.
 *
 * Any `RequestOption` set here can be overridden
 * on a per-request basis by the the options
 * given to `fetch`.
 */
type FetchClientOptions = {
  /**
   * Get the rootUrl for each request.
   */
  getRootUrl?: (input: string) => Promise<string> | string;
} & RequestOptions;

/**
 * Create a wrapper around `window.fetch()` with some
 * nice additions such as timeouts, automatic retrying and
 * interceptors.
 */
export function createFetch({
  getRootUrl = () => '',
  timeout: defaultTimeout = 0,
  retryOn: defaultRetryOn = error => {
    if (error instanceof HttpError) {
      return error.response.status === 503;
    }

    return error instanceof TimeoutError;
  },
  headers: defaultHeaders,
  ...defaultOptions
}: FetchClientOptions) {
  const interceptors: FetchInterceptor[] = [];

  async function fetchJson<T>(
    url: string,
    options: RequestOptions = {}
  ): Promise<HttpResponse<T>> {
    const rootUrl = await getRootUrl(url);

    const createRequest = async () => {
      const headers = {
        'X-Request-ID': nanoid(),
        ...defaultHeaders,
        ...options.headers,
      };

      const request = new Request(`${rootUrl}${url}`, {
        credentials: 'include',
        ...defaultOptions,
        ...options,
        headers,
      });

      return request;
    };

    const request = await createRequest();

    return retry(async () => {
      const timeoutMs = options.timeout ?? defaultTimeout ?? 0;

      const execute = async () => {
        for (const interceptor of interceptors) {
          if (interceptor.request) {
            await interceptor.request(request);
          }
        }

        if (!timeoutMs) {
          return fetch(request);
        }

        const { start, clear } = timeout(timeoutMs);
        return Promise.race([start(), fetch(request)]).finally(clear);
      };

      const response: HttpResponse<T> = await execute();

      const jsonData = await response.json().then(
        (json: T) => json,
        () => undefined
      );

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
    }, options.retryOn || defaultRetryOn);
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

export class HttpError<T> extends Error {
  response: HttpResponse<T>;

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

export function timeout(ms = 1000) {
  let timeoutId: any;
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

function retry<T>(
  fn: (...args: any[]) => Promise<T>,
  shouldRetry: (error: Error) => Promise<boolean> | boolean
) {
  const execute: typeof fn = async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      if (await shouldRetry(error)) {
        return execute();
      }

      throw error;
    }
  };

  return execute();
}
