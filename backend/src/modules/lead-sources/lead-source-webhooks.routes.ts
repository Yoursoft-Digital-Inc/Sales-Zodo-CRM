import { Router } from 'express';
import { leadWebhookRateLimiter } from '../../common/middleware/rateLimiter.middleware';
import { leadSourceWebhooksController } from './lead-source-webhooks.controller';

const router = Router();

/**
 * POST /webhooks/leads/:sourceId
 * Public webhook endpoint for external lead ingestion.
 */
router.post('/:sourceId', leadWebhookRateLimiter, leadSourceWebhooksController.receive.bind(leadSourceWebhooksController));

export default router;
