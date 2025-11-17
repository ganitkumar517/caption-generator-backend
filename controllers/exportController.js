import path from 'path';
import fs from 'fs';
import { execSync } from 'child_process';
import Caption from '../models/Caption.js';

// Convert captions to SRT format for FFmpeg
function captionsToSRT(captions) {
    let srtContent = '';

    captions.forEach((caption, index) => {
        const startTime = formatSRTTime(caption.start);
        const endTime = formatSRTTime(caption.end);

        srtContent += `${index + 1}\n`;
        srtContent += `${startTime} --> ${endTime}\n`;
        srtContent += `${caption.text}\n\n`;
    });

    return srtContent;
}

// Format time for SRT (HH:MM:SS,mmm)
function formatSRTTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

// Create ASS subtitle file for styled captions
function captionsToASS(captions, style = 'bottom-subtitle') {
    let assContent = `[Script Info]
Title: Caption Studio Export
ScriptType: v4.00+
WrapStyle: 0
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
`;

    // Define styles based on caption style
    if (style === 'bottom-subtitle') {
        assContent += `Style: Default,Noto Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,2,2,10,10,80,1\n`;
    } else if (style === 'top-bar') {
        assContent += `Style: Default,Noto Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&HCC000000,-1,0,0,0,100,100,0,0,1,3,0,8,40,40,20,1\n`;
    } else if (style === 'karaoke') {
        assContent += `Style: Default,Noto Sans,48,&H00FFFFFF,&H0038BDF8,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,2,2,10,10,80,1\n`;
    }

    assContent += `
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

    captions.forEach((caption) => {
        const startTime = formatASSTime(caption.start);
        const endTime = formatASSTime(caption.end);

        // Clean text and escape special characters
        const text = caption.text.replace(/\n/g, '\\N');

        assContent += `Dialogue: 0,${startTime},${endTime},Default,,0,0,0,,${text}\n`;
    });

    return assContent;
}

// Format time for ASS (H:MM:SS.cc)
function formatASSTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const cs = Math.floor((seconds % 1) * 100);

    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export const exportVideo = async (req, res) => {
    let srtPath = null;
    let assPath = null;
    let outputPath = null;
    let tempVideoPath = null;

    try {
        const { videoUrl, videoId, captionStyle = 'bottom-subtitle' } = req.body;

        if (!videoUrl) {
            return res.status(400).json({
                error: 'Video URL is required',
                details: 'Please provide a videoUrl in the request body'
            });
        }

        console.log('Starting video export with captions...');
        console.log('Video URL:', videoUrl);
        console.log('Caption Style:', captionStyle);

        // Get captions from database or request body
        let captions = [];
        if (videoId) {
            const captionDoc = await Caption.findOne({ videoId });
            if (captionDoc && captionDoc.captions) {
                captions = captionDoc.captions;
                console.log(`Found ${captions.length} captions in database`);
            }
        }

        // If no captions in DB, check request body
        if (captions.length === 0 && req.body.captions) {
            captions = req.body.captions;
            console.log(`Using ${captions.length} captions from request`);
        }

        if (captions.length === 0) {
            return res.status(400).json({
                error: 'No captions found',
                details: 'Please generate captions first or provide them in the request'
            });
        }

        // Determine video file path
        let videoPath;

        // Check if it's a URL from our server
        if (videoUrl.includes('/uploads/videos/')) {
            // Extract filename from URL
            const urlParts = videoUrl.split('/uploads/videos/');
            const filename = urlParts[urlParts.length - 1];
            videoPath = path.join('uploads', 'videos', filename);
            console.log('Extracted local path:', videoPath);
        } else if (videoUrl.startsWith('http')) {
            // External URL - need to download
            console.log('Downloading video from external URL...');
            const https = await import('https');
            const http = await import('http');

            tempVideoPath = path.join('uploads', 'temp', `temp-${Date.now()}.mp4`);
            const tempDir = path.join('uploads', 'temp');
            if (!fs.existsSync(tempDir)) {
                fs.mkdirSync(tempDir, { recursive: true });
            }

            // Download file
            const protocol = videoUrl.startsWith('https') ? https : http;
            const file = fs.createWriteStream(tempVideoPath);

            await new Promise((resolve, reject) => {
                protocol.get(videoUrl, (response) => {
                    response.pipe(file);
                    file.on('finish', () => {
                        file.close();
                        resolve();
                    });
                }).on('error', (err) => {
                    fs.unlinkSync(tempVideoPath);
                    reject(err);
                });
            });

            videoPath = tempVideoPath;
            console.log('Video downloaded to:', videoPath);
        } else {
            // Assume it's already a local path
            videoPath = videoUrl;
            console.log('Using provided path:', videoPath);
        }

        // Verify video exists
        if (!fs.existsSync(videoPath)) {
            throw new Error(`Video file not found at path: ${videoPath}`);
        }

        console.log('Video file found:', videoPath);
        console.log('Video file size:', fs.statSync(videoPath).size, 'bytes');

        // Create subtitle files
        const timestamp = Date.now();
        const tempDir = path.join('uploads', 'temp');
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }

        // Create SRT file (simple format)
        srtPath = path.join(tempDir, `captions-${timestamp}.srt`);
        const srtContent = captionsToSRT(captions);
        fs.writeFileSync(srtPath, srtContent, 'utf8');
        console.log('SRT file created:', srtPath);

        // Create ASS file (styled format)
        assPath = path.join(tempDir, `captions-${timestamp}.ass`);
        const assContent = captionsToASS(captions, captionStyle);
        fs.writeFileSync(assPath, assContent, 'utf8');
        console.log('ASS file created:', assPath);

        // Output path for exported video
        const exportDir = path.join('uploads', 'exports');
        if (!fs.existsSync(exportDir)) {
            fs.mkdirSync(exportDir, { recursive: true });
        }
        outputPath = path.join(exportDir, `captioned-${timestamp}.mp4`);

        console.log('Starting FFmpeg encoding...');

        // Build FFmpeg command with proper path escaping
        const videoPathEscaped = videoPath.replace(/'/g, "'\\''");
        const assPathEscaped = assPath.replace(/'/g, "'\\''");
        const outputPathEscaped = outputPath.replace(/'/g, "'\\''");

        // Primary command with ASS subtitles (better styling)
        let ffmpegCommand = `ffmpeg -i '${videoPathEscaped}' -vf "ass='${assPathEscaped}'" -c:v libx264 -preset medium -crf 23 -c:a copy '${outputPathEscaped}' -y`;

        console.log('FFmpeg command:', ffmpegCommand);

        try {
            execSync(ffmpegCommand, {
                stdio: 'pipe',
                maxBuffer: 50 * 1024 * 1024 // 50MB buffer
            });
            console.log('Video encoded successfully with ASS subtitles');
        } catch (ffmpegError) {
            console.error('ASS subtitle error:', ffmpegError.message);
            console.log('Trying fallback with SRT subtitles...');

            // Fallback with SRT
            const srtPathEscaped = srtPath.replace(/'/g, "'\\''");
            ffmpegCommand = `ffmpeg -i '${videoPathEscaped}' -vf "subtitles='${srtPathEscaped}':force_style='FontName=Noto Sans,FontSize=24,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=2'" -c:v libx264 -preset medium -crf 23 -c:a copy '${outputPathEscaped}' -y`;

            execSync(ffmpegCommand, {
                stdio: 'pipe',
                maxBuffer: 50 * 1024 * 1024
            });
            console.log('Video encoded successfully with SRT subtitles (fallback)');
        }

        // Verify output file exists
        if (!fs.existsSync(outputPath)) {
            throw new Error('Output file was not created by FFmpeg');
        }

        console.log('Video exported successfully:', outputPath);
        console.log('Output file size:', fs.statSync(outputPath).size, 'bytes');

        // Generate download URL
        const downloadUrl = `${req.protocol}://${req.get('host')}/uploads/exports/${path.basename(outputPath)}`;

        res.json({
            success: true,
            downloadUrl,
            filename: path.basename(outputPath),
            size: fs.statSync(outputPath).size,
            message: 'Video exported successfully with captions'
        });

    } catch (error) {
        console.error('Export error:', error);

        let errorMessage = 'Failed to export video';
        let errorDetails = error.message;

        if (error.message.includes('FFmpeg') || error.message.includes('ffmpeg')) {
            errorMessage = 'Video encoding failed';
            errorDetails = 'FFmpeg error during caption embedding. Make sure FFmpeg is installed: brew install ffmpeg';
        } else if (error.message.includes('not found')) {
            errorMessage = 'Video file not found';
            errorDetails = 'The video file could not be located. Please try uploading again.';
        }

        res.status(500).json({
            error: errorMessage,
            details: errorDetails,
            stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    } finally {
        // Cleanup temporary files after a delay
        setTimeout(() => {
            try {
                if (srtPath && fs.existsSync(srtPath)) {
                    fs.unlinkSync(srtPath);
                    console.log('Cleaned up SRT file');
                }
                if (assPath && fs.existsSync(assPath)) {
                    fs.unlinkSync(assPath);
                    console.log('Cleaned up ASS file');
                }
                if (tempVideoPath && fs.existsSync(tempVideoPath)) {
                    fs.unlinkSync(tempVideoPath);
                    console.log('Cleaned up temporary video file');
                }
            } catch (cleanupError) {
                console.error('Cleanup error:', cleanupError.message);
            }
        }, 5000); // Wait 5 seconds before cleanup
    }
};

// Download exported video
export const downloadExport = async (req, res) => {
    try {
        const filename = req.params.filename;
        const filepath = path.join('uploads', 'exports', filename);

        console.log('Download requested for:', filename);

        if (!fs.existsSync(filepath)) {
            console.error('File not found:', filepath);
            return res.status(404).json({
                error: 'File not found',
                details: 'The exported video file does not exist'
            });
        }

        // Set headers for download
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', fs.statSync(filepath).size);

        // Stream the file
        const fileStream = fs.createReadStream(filepath);
        fileStream.pipe(res);

        console.log('Streaming file:', filename);


    } catch (error) {
        console.error('Download error:', error);
        res.status(500).json({
            error: 'Download failed',
            details: error.message
        });
    }
};