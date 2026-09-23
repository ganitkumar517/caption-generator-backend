import fs from 'fs';
import Video from '../models/Video.js';
import Caption from '../models/Caption.js';
import { trimVideoToMaxDuration, MAX_VIDEO_DURATION_SECONDS } from '../utils/videoDuration.js';
import { safeUnlink, resolveUploadVideoPath } from '../utils/cleanup.js';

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
        if (req.file?.path) safeUnlink(req.file.path);
        res.status(500).json({
            error: 'Failed to upload video',
            details: error.message
        });
    }
};

/**
 * Remove a temp upload: disk file + captions + DB row.
 * Used when the user refreshes, leaves, or replaces the video.
 */
export const deleteVideo = async (req, res) => {
    try {
        const videoId = req.params.id || req.body?.videoId;
        if (!videoId) {
            return res.status(400).json({ error: 'videoId is required' });
        }

        const video = await Video.findById(videoId);
        if (!video) {
            // Already gone — treat as success so client cleanup is idempotent.
            return res.json({ success: true, deleted: false });
        }

        const diskPath = resolveUploadVideoPath(video.filename) || video.path;
        if (diskPath) {
            safeUnlink(diskPath);
            // Sidecar audio leftover from caption extraction, if any
            if (diskPath.endsWith('.mp4')) {
                safeUnlink(diskPath.replace(/\.mp4$/i, '.mp3'));
            }
        }

        await Caption.deleteMany({ videoId: video._id });
        await video.deleteOne();

        console.log('Temp video cleaned:', videoId, video.filename);
        res.json({ success: true, deleted: true });
    } catch (error) {
        console.error('Delete video error:', error);
        res.status(500).json({
            error: 'Failed to delete video',
            details: error.message
        });
    }
};

/**
 * Beacon-friendly cleanup (page unload / refresh).
 */
export const cleanupVideo = async (req, res) => {
    req.params = { ...(req.params || {}), id: req.body?.videoId };
    return deleteVideo(req, res);
};
