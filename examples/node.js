require('isomorphic-fetch');

const {
  createFetch,
  TimeoutError,
  delay,
  HttpError,
} = require('../dist/fetch.cjs');

const fetch = createFetch({
  getRootUrl: () => 'https://jsonplaceholder.typicode.com',
});

fetch.intercept({
  request: request => {
    console.log(request.headers.get('x-request-id'));
  },
});

fetch('/todos', { timeout: 5 })
  .then(response => {
    console.log(response.jsonData);
  })
  .catch(error => {
    console.error(error);
  });
