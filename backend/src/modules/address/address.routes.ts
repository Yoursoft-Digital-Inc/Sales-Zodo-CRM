import { Router } from 'express';
import { addressController } from './address.controller';
import { loadEmployee } from '../../common/middleware/auth.middleware';
import { paidLookupRateLimiter } from '../../common/middleware/rateLimiter.middleware';

const router = Router();

router.use(loadEmployee);
router.use(paidLookupRateLimiter);

router.get('/autocomplete', addressController.autocomplete.bind(addressController));
router.post('/place-details', addressController.getPlaceDetails.bind(addressController));

export default router;
