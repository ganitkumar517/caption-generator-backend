import express from 'express';
import { exportVideo, downloadExport } from '../controllers/exportController.js';

const router = express.Router();

// Export video with captions burned in
router.post('/video', exportVideo);

// Download exported video
router.get('/download/:filename', downloadExport);

export default router;