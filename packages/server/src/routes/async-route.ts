import type { NextFunction, Request, RequestHandler, Response } from 'express'

type AsyncRouteHandler = (
  request: Request,
  response: Response,
  next: NextFunction,
) => Promise<unknown>

/** Express 4 does not forward rejected route promises to error middleware. */
export function asyncRoute(handler: AsyncRouteHandler): RequestHandler {
  return (request, response, next) => {
    void handler(request, response, next).catch(next)
  }
}
