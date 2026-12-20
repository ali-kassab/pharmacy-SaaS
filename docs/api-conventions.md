# API conventions

Two cross-cutting conventions every endpoint inherits. They are engineering conventions set by the
implementation, not product requirements: the specification says REST only and says nothing about
error bodies or request ids. If the owner wants a different shape, it changes here and in one filter.

## Request id

Every request gets an id. A caller may supply one in `X-Request-Id`; if it does not, the API generates
one. The id is returned in the `X-Request-Id` response header and appears in every error body and every
server-side log line for that request.

Why: a support conversation can quote one value and the log can be found without guessing a timestamp.

## Error body

Every error response, from a validation failure to a 404 to an unhandled exception, has one shape:

```json
{
  "statusCode": 404,
  "error": "NOT_FOUND",
  "message": "Cannot GET /no-such-route",
  "path": "/no-such-route",
  "requestId": "3f6c1f4e-2c1b-4b0e-9a1e-5f0d2b7c8a91",
  "timestamp": "2026-12-20T04:25:11.482Z"
}
```

- `statusCode` is the HTTP status, repeated in the body so a client that only reads the body still has it.
- `error` is the status name (`NOT_FOUND`, `BAD_REQUEST`, `INTERNAL_SERVER_ERROR`).
- `message` is a string, or an array of strings when several validation messages apply.
- `path` is the request path.
- `requestId` is the id above, or `null` if the middleware did not run.
- `timestamp` is ISO 8601 in UTC.

## What a 5xx never contains

An internal failure returns `"message": "Internal server error"` and nothing else about the cause. The
exception message and stack go to the server log, tagged with the request id. A database error, a
connection string or an internal path never reaches a client.

## Not decided here

- **Success response shapes** are per endpoint and are set with the endpoint, not globally.
- **Pagination, filtering and sorting** conventions are not defined yet, because no list endpoint exists.
- **API versioning** is not introduced: the specification does not ask for it, and adding a prefix now
  would be a decision the owner has not made.
