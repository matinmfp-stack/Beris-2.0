import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/**
 * Express 4 does not wait for async handlers: one that fails would end the whole process.
 * After this call, the failure of any route registered on `app` goes to the error handler instead.
 */
export function forwardAsyncErrors(app: Express): void {
  const routes = app as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const method of METHODS) {
    const register = routes[method].bind(app);
    routes[method] = (...args) => register(...args.map((arg) => (typeof arg === 'function' ? guarded(arg as RequestHandler) : arg)));
  }
}

function guarded(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const result: unknown = handler(req, res, next);
    if (result instanceof Promise) result.catch(next);
  };
}
