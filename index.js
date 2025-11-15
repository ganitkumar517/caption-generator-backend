import express from 'express';
import cors from 'cors';
import multer from 'multer';
import mongoose from 'mongoose';
import path from 'path';
import fs from 'fs';
import FormData from 'form-data';
import fetch from 'node-fetch';

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static('uploads'));

// MongoDB Connection
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/caption-studio';
mongoose.connect(MONGODB_URI)
    .then(() => console.log('Connected to MongoDB'))
    .catch(err => console.error('MongoDB connection error:', err));

// Video Schema
const videoSchema = new mongoose.Schema({
    filename: String,
    originalName: String,
    path: String,
    url: String,
    uploadedAt: { type: Date, default: Date.now }
});

const Video = mongoose.model('Video', videoSchema);

// Caption Schema
const captionSchema = new mongoose.Schema({
    videoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Video' },
    captions: [{
        id: String,
        start: Number,
        end: Number,
        text: String
    }],
    createdAt: { type: Date, default: Date.now }
});

const Caption = mongoose.model('Caption', captionSchema);

// Configure multer for file uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadDir = 'uploads/videos';
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 100 * 1024 * 1024 }, // 100MB limit
    fileFilter: (req, file, cb) => {
        const allowedTypes = /mp4|avi|mov|mkv/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);

        if (extname && mimetype) {
            return cb(null, true);
        }
        cb(new Error('Only video files are allowed'));
    }
});

// Routes

// Upload video
app.post('/api/videos/upload', upload.single('video'), async (req, res) => {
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
});

// Generate captions using free Whisper API alternatives
app.post('/api/captions/generate', async (req, res) => {
    try {
        const { videoUrl, videoId } = req.body;

        if (!videoUrl) {
            return res.status(400).json({ error: 'Video URL is required' });
        }

        // Option 1: Use Hugging Face Inference API (Free tier available)
        // Sign up at https://huggingface.co/ and get API key
        const HF_API_KEY = process.env.HUGGING_FACE_API_KEY;

        if (!HF_API_KEY) {
            // Return mock captions for development without API key
            const mockCaptions = generateMockCaptions();

            if (videoId) {
                const caption = new Caption({
                    videoId,
                    captions: mockCaptions
                });
                await caption.save();
            }

            return res.json({ captions: mockCaptions });
        }

        // Download video to extract audio
        const videoResponse = await fetch(videoUrl);
        const videoBuffer = await videoResponse.buffer();

        // Use Hugging Face Whisper model (free tier)
        const formData = new FormData();
        formData.append('file', videoBuffer, 'video.mp4');

        const response = await fetch(
            'https://api-inference.huggingface.co/models/openai/whisper-large-v3',
            {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${HF_API_KEY}`,
                },
                body: formData
            }
        );

        if (!response.ok) {
            throw new Error('Transcription failed');
        }

        const result = await response.json();

        // Convert to caption format
        const captions = processTranscription(result);

        if (videoId) {
            const caption = new Caption({
                videoId,
                captions
            });
            await caption.save();
        }

        res.json({ captions });
    } catch (error) {
        console.error('Caption generation error:', error);
        res.status(500).json({ error: 'Failed to generate captions' });
    }
});

// Get captions for a video
app.get('/api/captions/:videoId', async (req, res) => {
    try {
        const caption = await Caption.findOne({ videoId: req.params.videoId });

        if (!caption) {
            return res.status(404).json({ error: 'Captions not found' });
        }

        res.json({ captions: caption.captions });
    } catch (error) {
        console.error('Error fetching captions:', error);
        res.status(500).json({ error: 'Failed to fetch captions' });
    }
});

// Update captions
app.put('/api/captions/:videoId', async (req, res) => {
    try {
        const { captions } = req.body;

        let caption = await Caption.findOne({ videoId: req.params.videoId });

        if (!caption) {
            caption = new Caption({
                videoId: req.params.videoId,
                captions
            });
        } else {
            caption.captions = captions;
        }

        await caption.save();
        res.json({ success: true, captions: caption.captions });
    } catch (error) {
        console.error('Error updating captions:', error);
        res.status(500).json({ error: 'Failed to update captions' });
    }
});

// Helper functions

function generateMockCaptions() {
    // Mock captions for development
    return [
        {
            id: 'caption-1',
            start: 0,
            end: 2.5,
            text: 'Hello everyone, welcome to our video'
        },
        {
            id: 'caption-2',
            start: 2.5,
            end: 5.0,
            text: 'आज हम बात करेंगे caption generation के बारे में'
        },
        {
            id: 'caption-3',
            start: 5.0,
            end: 8.0,
            text: 'This is a demo of Hinglish caption support'
        }
    ];
}

function processTranscription(result) {
    // Process Hugging Face Whisper output
    if (result.chunks) {
        return result.chunks.map((chunk, index) => ({
            id: `caption-${index}`,
            start: chunk.timestamp[0],
            end: chunk.timestamp[1],
            text: chunk.text.trim()
        }));
    }

    // Fallback for different response formats
    if (result.text) {
        // Simple split by sentences if timestamps not available
        const sentences = result.text.match(/[^.!?]+[.!?]+/g) || [result.text];
        const duration = 3; // Assume 3 seconds per sentence

        return sentences.map((sentence, index) => ({
            id: `caption-${index}`,
            start: index * duration,
            end: (index + 1) * duration,
            text: sentence.trim()
        }));
    }

    return generateMockCaptions();
}

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
});

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});