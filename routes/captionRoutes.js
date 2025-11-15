import express from 'express';
import { generateCaptions, getCaptions, updateCaptions } from '../controllers/captionController.js';

const router = express.Router();

// Generate captions
router.post('/generate', generateCaptions);

// Get captions for a video
router.get('/:videoId', getCaptions);

// Update captions
router.put('/:videoId', updateCaptions);

export default router;

