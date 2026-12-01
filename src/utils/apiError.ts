export class ApiError extends Error {
  statusCode: number;
  isOperational: boolean;

  constructor(statusCode: number, message: string, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class BadRequestError extends ApiError {
  constructor(message = 'Bad Request') {
    super(400, message);
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = 'Unauthorized') {
    super(401, message);
  }
}

export class ForbiddenError extends ApiError {
  constructor(message = 'Forbidden') {
    super(403, message);
  }
}

export class NotFoundError extends ApiError {
  constructor(message = 'Not Found') {
    super(404, message);
  }
}

export class ConflictError extends ApiError {
  constructor(message = 'Conflict') {
    super(409, message);
  }
}

export class ValidationError extends ApiError {
  errors: Record<string, string>[];

  constructor(message = 'Validation Error', errors: Record<string, string>[] = []) {
    super(422, message);
    this.errors = errors;
  }
}

// A feature whose credentials/config aren't set (e.g. WhatsApp before its
// env vars exist). The server keeps running; only that feature answers 503.
export class ServiceUnavailableError extends ApiError {
  constructor(message = 'Service Unavailable') {
    super(503, message);
  }
}

// An upstream provider (Meta, etc.) refused or failed the request.
export class BadGatewayError extends ApiError {
  constructor(message = 'Bad Gateway') {
    super(502, message);
  }
}
