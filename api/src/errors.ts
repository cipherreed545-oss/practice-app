// Errors that routes throw on purpose. The error handler turns them into plain-English replies.
export class HttpError extends Error {
  readonly statusCode: number;
  /** Optional list of specific problems, for example each form field that is not valid. */
  readonly details?: string[];
  constructor(statusCode: number, message: string, details?: string[]) {
    super(message);
    this.statusCode = statusCode;
    this.details = details;
  }
}

export const notSetUp = () => new HttpError(403, 'Your account is not set up yet. Ask your practice admin.');
export const notFound = () => new HttpError(404, 'Not found.');
