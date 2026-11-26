/**
 * An expected, client-facing error. Anything thrown that is not an AppError
 * is treated as an unexpected 500 and its details are hidden from the client.
 */
export class AppError extends Error {
  /**
   * @param {number} statusCode HTTP status code
   * @param {string} code Stable machine-readable error code, e.g. "ROLE_NOT_FOUND"
   * @param {string} message Human-readable message
   * @param {unknown} [details] Optional extra data (e.g. validation issues)
   */
  constructor(statusCode, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message = 'Bad request', details) {
    return new AppError(400, 'BAD_REQUEST', message, details);
  }

  static unauthorized(message = 'Authentication required') {
    return new AppError(401, 'UNAUTHORIZED', message);
  }

  static forbidden(message = 'You do not have permission to perform this action') {
    return new AppError(403, 'FORBIDDEN', message);
  }

  static notFound(message = 'Resource not found') {
    return new AppError(404, 'NOT_FOUND', message);
  }

  static conflict(message = 'Resource already exists', details) {
    return new AppError(409, 'CONFLICT', message, details);
  }
}
