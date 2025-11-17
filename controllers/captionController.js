import Caption from '../models/Caption.js';
import FormData from 'form-data';
import fetch from 'node-fetch';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

// Extract audio from video using ffmpeg
async function extractAudio(videoPath) {
    const audioPath = videoPath.replace(path.extname(videoPath), '.mp3');

    try {
        // Check if ffmpeg is available
        execSync('ffmpeg -version', { stdio: 'ignore' });

        // Extract audio - optimized for Whisper API (24kHz, mono)
        execSync(
            `ffmpeg -i "${videoPath}" -vn -ar 24000 -ac 1 -acodec libmp3lame -b:a 64k "${audioPath}" -y`,
            { stdio: 'ignore' }
        );

        console.log('Audio extracted successfully:', audioPath);
        return audioPath;
    } catch (error) {
        console.error('FFmpeg error:', error.message);
        throw new Error('FFmpeg not available or audio extraction failed');
    }
}

// Option 1: AssemblyAI (Recommended - Best accuracy, free tier)
async function generateCaptionsAssemblyAI(audioPath) {
    const ASSEMBLY_AI_KEY = process.env.ASSEMBLYAI_API_KEY;

    if (!ASSEMBLY_AI_KEY) {
        throw new Error('AssemblyAI API key not configured');
    }

    try {
        // Step 1: Upload audio file
        const audioData = fs.readFileSync(audioPath);
        const uploadResponse = await fetch('https://api.assemblyai.com/v2/upload', {
            method: 'POST',
            headers: {
                'authorization': ASSEMBLY_AI_KEY,
                'content-type': 'application/octet-stream'
            },
            body: audioData
        });

        const { upload_url } = await uploadResponse.json();

        // Step 2: Request transcription with timestamps
        const transcriptResponse = await fetch('https://api.assemblyai.com/v2/transcript', {
            method: 'POST',
            headers: {
                'authorization': ASSEMBLY_AI_KEY,
                'content-type': 'application/json'
            },
            body: JSON.stringify({
                audio_url: upload_url,
                language_code: 'hi', // Supports Hindi/Hinglish
                punctuate: true,
                format_text: true
            })
        });

        const transcript = await transcriptResponse.json();
        const transcriptId = transcript.id;

        // Step 3: Poll for completion
        let result;
        while (true) {
            const pollingResponse = await fetch(
                `https://api.assemblyai.com/v2/transcript/${transcriptId}`,
                {
                    headers: { 'authorization': ASSEMBLY_AI_KEY }
                }
            );
            result = await pollingResponse.json();

            if (result.status === 'completed') {
                break;
            } else if (result.status === 'error') {
                throw new Error('Transcription failed');
            }

            await new Promise(resolve => setTimeout(resolve, 3000));
        }

        // Convert to caption format
        return result.words.reduce((captions, word, index) => {
            const captionDuration = 3000; // 3 seconds per caption
            const captionIndex = Math.floor(word.start / captionDuration);

            if (!captions[captionIndex]) {
                captions[captionIndex] = {
                    id: `caption-${captionIndex}`,
                    start: (captionIndex * captionDuration) / 1000,
                    end: ((captionIndex + 1) * captionDuration) / 1000,
                    text: ''
                };
            }

            captions[captionIndex].text += (captions[captionIndex].text ? ' ' : '') + word.text;
            captions[captionIndex].end = word.end / 1000;

            return captions;
        }, []).filter(Boolean);

    } catch (error) {
        console.error('AssemblyAI error:', error);
        throw error;
    }
}

export const generateCaptions = async (req, res) => {
    let audioPath = null;
    let videoPath = null;

    try {
        const { videoUrl, videoId } = req.body;

        if (!videoUrl) {
            return res.status(400).json({
                error: 'Video URL is required',
                details: 'Please provide a videoUrl in the request body'
            });
        }

        console.log('Starting caption generation for:', videoUrl);

        // Handle video file path
        if (videoUrl.startsWith('http')) {
            // Download video if it's a remote URL
            console.log('Downloading video from URL...');
            const videoResponse = await fetch(videoUrl);

            if (!videoResponse.ok) {
                throw new Error(`Failed to download video: ${videoResponse.statusText}`);
            }

            const videoBuffer = await videoResponse.buffer();
            videoPath = path.join('uploads', 'temp', `video-${Date.now()}.mp4`);

            // Ensure temp directory exists
            const tempDir = path.join('uploads', 'temp');
            if (!fs.existsSync(tempDir)) {
                fs.mkdirSync(tempDir, { recursive: true });
            }

            fs.writeFileSync(videoPath, videoBuffer);
            console.log('Video downloaded to:', videoPath);
        } else {
            // Local file path
            videoPath = videoUrl.replace(/^.*\/uploads\//, 'uploads/');
            console.log('Using local video file:', videoPath);
        }

        // Verify video file exists
        if (!fs.existsSync(videoPath)) {
            throw new Error('Video file not found at path: ' + videoPath);
        }

        // Extract audio from video
        console.log('Extracting audio from video...');
        audioPath = await extractAudio(videoPath);

        // Generate captions using AI
        const captions = await generateCaptionsAssemblyAI(audioPath);

        // Save to database if videoId provided
        if (videoId) {
            console.log('Saving captions to database...');
            const caption = new Caption({
                videoId,
                captions
            });
            await caption.save();
            console.log('Captions saved to database');
        }

        res.json({
            success: true,
            captions,
            count: captions.length,
            provider: 'openai-whisper'
        });

    } catch (error) {
        console.error('Caption generation error:', error);

        // Provide helpful error messages
        let errorMessage = 'Failed to generate captions';
        let errorDetails = error.message;

        if (error.message.includes('API key')) {
            errorMessage = 'OpenAI API key not configured';
            errorDetails = 'Please add OPENAI_API_KEY to your .env file. Get your key from https://platform.openai.com/api-keys';
        } else if (error.message.includes('FFmpeg')) {
            errorMessage = 'FFmpeg not available';
            errorDetails = 'Please install FFmpeg: brew install ffmpeg (Mac) or apt install ffmpeg (Ubuntu)';
        } else if (error.message.includes('too large')) {
            errorMessage = 'Video file too large';
            errorDetails = error.message;
        }

        res.status(500).json({
            error: errorMessage,
            details: errorDetails,
            stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    } finally {
        // Cleanup temporary files
        if (audioPath && fs.existsSync(audioPath)) {
            try {
                fs.unlinkSync(audioPath);
                console.log('Cleaned up audio file:', audioPath);
            } catch (cleanupError) {
                console.error('Cleanup error for audio:', cleanupError.message);
            }
        }

        // Only delete video if it was downloaded (in temp directory)
        if (videoPath && videoPath.includes('/temp/') && fs.existsSync(videoPath)) {
            try {
                fs.unlinkSync(videoPath);
                console.log('Cleaned up video file:', videoPath);
            } catch (cleanupError) {
                console.error('Cleanup error for video:', cleanupError.message);
            }
        }
    }
};

export const getCaptions = async (req, res) => {
    try {
        const caption = await Caption.findOne({ videoId: req.params.videoId });

        if (!caption) {
            return res.status(404).json({
                error: 'Captions not found',
                details: `No captions found for video ID: ${req.params.videoId}`
            });
        }

        res.json({
            success: true,
            captions: caption.captions,
            count: caption.captions.length
        });
    } catch (error) {
        console.error('Error fetching captions:', error);
        res.status(500).json({
            error: 'Failed to fetch captions',
            details: error.message
        });
    }
};

export const updateCaptions = async (req, res) => {
    try {
        const { captions } = req.body;

        if (!captions || !Array.isArray(captions)) {
            return res.status(400).json({
                error: 'Invalid captions format',
                details: 'Captions must be an array'
            });
        }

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

        res.json({
            success: true,
            captions: caption.captions,
            count: caption.captions.length
        });
    } catch (error) {
        console.error('Error updating captions:', error);
        res.status(500).json({
            error: 'Failed to update captions',
            details: error.message
        });
    }
};