import Video from '../models/Video.js';

export const uploadVideo = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No video file uploaded' });
        }

        const videoUrl = `${req.protocol}://${req.get('host')}/uploads/videos/${req.file.filename}`;

        const video = new Video({
            filename: req.file.filename,
            originalName: req.file.originalname,
            path: req.file.path,
            url: videoUrl
        });

        await video.save();

        res.json({
            success: true,
            video: {
                id: video._id,
                url: videoUrl,
                filename: video.filename
            }
        });
    } catch (error) {
        console.error('Upload error:', error);
        res.status(500).json({ error: 'Failed to upload video' });
    }
};

