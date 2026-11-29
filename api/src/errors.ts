// Errors that routes throw on purpose. The error handler turns them into plain-English replies.
export class HttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const notSetUp = () => new HttpError(403, 'Your account is not set up yet. Ask your practice admin.');
export const notFound = () => new HttpError(404, 'Not found.');
