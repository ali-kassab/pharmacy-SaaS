# API conventions

Three cross-cutting conventions every endpoint inherits. They are engineering conventions set by the
implementation, not product requirements: the specification says REST only, and says nothing about
error bodies, request ids or date windows. If the owner wants a different shape, it changes here and in one filter.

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

## Date windows in list endpoints

A list endpoint that takes a time window accepts `from` and `to` in two forms:

- A plain date, `2026-12-21`. It means the whole day **in the display timezone** recorded in
  `docs/data-model.md` (`Africa/Cairo`), not the UTC day. A sale at 00:30 in Cairo belongs to that
  day, and its stored UTC timestamp is 22:30 on the day before.
- An ISO 8601 timestamp with an offset, `2026-12-21T09:00:00+02:00`. It is taken exactly. A timestamp
  with no offset is refused, because the zone it means would be a guess.

`from` is inclusive and `to` includes the whole unit named: the whole day for a date, the instant
itself for a timestamp. The two forms can be mixed. A window that runs backwards is a `400`.

Why: the pharmacy reads its books in local days, and the database stores UTC. Doing the conversion in
one place, with tests, keeps every future report from re-inventing it.

## What a 5xx never contains

An internal failure returns `"message": "Internal server error"` and nothing else about the cause. The
exception message and stack go to the server log, tagged with the request id. A database error, a
connection string or an internal path never reaches a client.

## Not decided here

- **Success response shapes** are per endpoint and are set with the endpoint, not globally.
- **Pagination, sorting and general filtering** are not defined yet. The sales list takes a date window
  and a `limit`; a cursor for paging older records is not designed.
- **API versioning** is not introduced: the specification does not ask for it, and adding a prefix now
  would be a decision the owner has not made.
