require('isomorphic-fetch');

const {
  createFetch,
  TimeoutError,
  delay,
  HttpError,
} = require('../dist/fetch.cjs');

const fetch = createFetch({
  getRootUrl: () => 'https://jsonplaceholder.typicode.com',
  retryOn: () => false,
});

fetch.intercept({
  request: request => {
    console.log(request.headers.get('x-request-id'));
  },
});

fetch('/todos', {
  timeout: 5,
  retryOn: createRetryOn({
    max: 5,
    isRetriable: isServiceUnavailableOrTimeout,
    getDelay: attempts => 200 * Math.pow(2, attempts - 1),
  }),
})
  .then(response => {
    console.log(response.jsonData);
  })
  .catch(error => {
    console.error(error);
  });

function createRetryOn({ max, isRetriable, getDelay }) {
  let attempts = 0;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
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

function isServiceUnavailableOrTimeout(error) {
  if (error instanceof HttpError) {
    return error.response.status === 503;
  }

  return error instanceof TimeoutError;
}
