// Errors that map to an HTTP status and a stable machine-readable code.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new ApiError(400, code, message, details);
export const notFound = (code: string, message: string) => new ApiError(404, code, message);
export const unavailable = (code: string, message: string) => new ApiError(503, code, message);
export const conflict = (code: string, message: string, details?: unknown) => new ApiError(409, code, message, details);
export const tooMany = (code: string, retryAfterSec: number) =>
  new ApiError(429, code, `too many requests, retry in ${retryAfterSec}s`, { retry_after_sec: retryAfterSec }, { 'retry-after': String(retryAfterSec) });
