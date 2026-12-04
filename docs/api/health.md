# API health

`GET /api/v1/health` returns HTTP 200 with a JSON liveness response.

```json
{
  "status": "ok",
  "version": "0.1.0",
  "timestamp": "2026-12-02T12:00:00.000Z"
}
```

- `status` means this Fastify process served the health request.
- `version` comes from the API workspace package manifest.
- `timestamp` is the request-time UTC timestamp as serialized by `Date.toISOString()`.

The API and desktop use `HealthResponseV1` from `@tracemate/contracts`. The desktop validates the returned JSON before showing a connected state.

For local PostgreSQL and Redis readiness, use `npm run infra:status`. A healthy Compose service passes its container health check. Application-level readiness probes belong with future dependency integration.
