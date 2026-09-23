import Video from '../models/Video.js';
import { trimVideoToMaxDuration, MAX_VIDEO_DURATION_SECONDS } from '../utils/videoDuration.js';

export const uploadVideo = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No video file uploaded' });
        }

        // Cap uploaded videos at 60s (keep shorter videos as-is)
        const trimResult = trimVideoToMaxDuration(req.file.path, MAX_VIDEO_DURATION_SECONDS);

        const videoUrl = `${req.protocol}://${req.get('host')}/uploads/videos/${req.file.filename}`;

        const video = new Video({
            filename: req.file.filename,
            originalName: req.file.originalname,
            path: req.file.path,
            url: videoUrl,
            duration: trimResult.duration,
            originalDuration: trimResult.originalDuration,
            trimmed: trimResult.trimmed
        });

        await video.save();

        res.json({
            success: true,
            video: {
                id: video._id,
                url: videoUrl,
                filename: video.filename,
                duration: trimResult.duration,
                originalDuration: trimResult.originalDuration,
                trimmed: trimResult.trimmed,
                maxDuration: MAX_VIDEO_DURATION_SECONDS
            }
        });
    } catch (error) {
        console.error('Upload error:', error);
        res.status(500).json({
            error: 'Failed to upload video',
            details: error.message
        });
    }
};
