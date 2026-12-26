import { NextFunction, Request, RequestHandler, Response } from 'express';
import { logger } from '../utils/logger';

/**
 * Back-pressure: when more requests are open than the server can finish, new
 * ones get a quick "busy, try again" answer instead of piling up behind the
 * database pool until everything times out.
 *
 * Health checks always pass. Live event streams (…/stream) stay open for as long
 * as a tab does and cost almost nothing, so they are not counted.
 */
export function loadShed(maxOpen: number): RequestHandler {
  let open = 0;
  let lastWarning = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    if (maxOpen <= 0 || req.path === '/health' || req.path === '/api/health' || req.path.endsWith('/stream')) {
      next();
      return;
    }
    if (open >= maxOpen) {
      if (Date.now() - lastWarning > 10_000) {
        lastWarning = Date.now();
        logger.warn('Server busy: refusing new requests', { open, maxOpen });
      }
      res.setHeader('Retry-After', '2');
      res.status(503).json({
        success: false,
        message: 'The server is busy. Please try again in a moment.',
        code: 'SERVER_BUSY',
        retryAfter: 2,
      });
      return;
    }
    open += 1;
    // 'close' fires once per response, whether it finished or the client left.
    res.once('close', () => { open -= 1; });
    next();
  };
}
