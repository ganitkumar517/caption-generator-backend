import Caption from '../models/Caption.js';
import FormData from 'form-data';
import fetch from 'node-fetch';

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

export const generateCaptions = async (req, res) => {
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
};

export const getCaptions = async (req, res) => {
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
};

export const updateCaptions = async (req, res) => {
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
};

