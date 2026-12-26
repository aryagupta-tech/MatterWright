export class ApiFailure extends Error {
  status: 400 | 401 | 402 | 403 | 404 | 409 | 413 | 422 | 429 | 502 | 503;
  code: string;
  details?: unknown;
  constructor(status: ApiFailure["status"], code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}
export const notFound = (what: string) => new ApiFailure(404, "not_found", `That ${what} does not exist, or you do not have access to it`);
export const forbidden = (message: string) => new ApiFailure(403, "forbidden", message);
export const conflict = (code: string, message: string, details?: unknown) => new ApiFailure(409, code, message, details);
