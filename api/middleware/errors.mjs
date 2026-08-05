// Express 4 does not catch rejected promises thrown from async route handlers — an unhandled
// rejection reaches Node's default handler, which (Node >=15) terminates the process. Wrap any
// async handler in asyncHandler() so a thrown/rejected error is routed to Express's normal error
// pipeline instead, and register errorHandler as the terminal middleware so it always resolves
// to a JSON response instead of a stack trace or a dead server.
export function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// eslint-disable-next-line no-unused-vars -- Express identifies error middleware by arity (4 args)
export function errorHandler(err, req, res, _next) {
  console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'internal error' });
}
