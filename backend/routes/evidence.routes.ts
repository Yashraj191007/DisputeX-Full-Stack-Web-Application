import { Router } from 'express';
import { evidenceController } from '../controllers/evidence.controller';
import { uploadService } from '../storage/upload.service';
import { authenticate } from '../middleware/auth.middleware';
import { validate } from '../middleware/validation.middleware';
import { uploadEvidenceSchema } from '../validators/evidence.validator';

const router = Router();

// All evidence routes require authentication
router.use(authenticate);

// POST /api/evidence/:id/upload — upload immutable evidence for a dispute
router.post('/:id/upload', validate(uploadEvidenceSchema), uploadService.single('file'), evidenceController.uploadEvidence);

// GET /api/evidence/:id — get evidence URL and metadata for a dispute
router.get('/:id', validate(uploadEvidenceSchema), evidenceController.getEvidence);

// POST /api/evidence/:id/verify — recompute SHA-256 and verify stored evidence integrity
router.post('/:id/verify', validate(uploadEvidenceSchema), evidenceController.verifyEvidence);

export default router;
