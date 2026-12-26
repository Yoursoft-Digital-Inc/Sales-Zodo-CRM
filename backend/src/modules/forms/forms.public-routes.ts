import { Router } from 'express';
import { validate } from '../../common/middleware/validate.middleware';
import { publicReadRateLimiter, publicWriteRateLimiter } from '../../common/middleware/rateLimiter.middleware';
import { formsController } from './forms.controller';
import { publicFormIdSchema, publicSubmissionSchema } from './forms.validators';

const router = Router();

router.get('/:publicId', publicReadRateLimiter, validate(publicFormIdSchema), formsController.publicForm.bind(formsController));
router.post('/:publicId/submit', publicWriteRateLimiter, validate(publicFormIdSchema), validate(publicSubmissionSchema), formsController.publicSubmit.bind(formsController));
router.post('/:publicId/view', publicReadRateLimiter, validate(publicFormIdSchema), formsController.publicView.bind(formsController));
router.get('/:publicId/embed.js', publicReadRateLimiter, validate(publicFormIdSchema), formsController.embedJs.bind(formsController));

export default router;
