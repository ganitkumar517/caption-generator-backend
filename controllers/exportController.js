import path from 'path';
import fs from 'fs';
import { execFileSync, execSync } from 'child_process';
import Caption from '../models/Caption.js';
import { MAX_VIDEO_DURATION_SECONDS } from '../utils/videoDuration.js';
import { renderCaptionOverlayFrame, buildCaptionAnimationKeyframes } from '../utils/captionOverlayRenderer.js';

const FFMPEG_BIN = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE_BIN = process.env.FFPROBE_PATH || 'ffprobe';

function captionsToSRT(captions) {
    let srtContent = '';

    captions.forEach((caption, index) => {
        const startTime = formatSRTTime(caption.start);
        const endTime = formatSRTTime(caption.end);
        const text = String(caption.text || '')
            .replace(/\r/g, '')
            .trim();

        srtContent += `${index + 1}\n`;
        srtContent += `${startTime} --> ${endTime}\n`;
        srtContent += `${text}\n\n`;
    });

    return srtContent;
}

function formatSRTTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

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

    if (style === 'bottom-subtitle') {
        assContent += `Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,2,2,10,10,80,1\n`;
    } else if (style === 'top-bar') {
        assContent += `Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&HCC000000,-1,0,0,0,100,100,0,0,1,3,0,8,40,40,20,1\n`;
    } else if (style === 'karaoke') {
        assContent += `Style: Default,Arial,48,&H00FFFFFF,&H0038BDF8,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,2,2,10,10,80,1\n`;
    }

    assContent += `
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

    captions.forEach((caption) => {
        const startTime = formatASSTime(caption.start);
        const endTime = formatASSTime(caption.end);
        const text = String(caption.text || '')
            .replace(/\\/g, '\\\\')
            .replace(/\n/g, '\\N')
            .replace(/\{/g, '\\{')
            .replace(/\}/g, '\\}');

        assContent += `Dialogue: 0,${startTime},${endTime},Default,,0,0,0,,${text}\n`;
    });

    return assContent;
}

function formatASSTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const cs = Math.floor((seconds % 1) * 100);

    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function getFfmpegFilters() {
    try {
        const out = execSync(`${FFMPEG_BIN} -hide_banner -filters`, {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe']
        });
        return {
            ass: /\bass\b/.test(out),
            subtitles: /\bsubtitles\b/.test(out),
            drawtext: /\bdrawtext\b/.test(out),
            overlay: /\boverlay\b/.test(out)
        };
    } catch {
        return { ass: false, subtitles: false, drawtext: false, overlay: false };
    }
}

function runFfmpeg(args) {
    try {
        execFileSync(FFMPEG_BIN, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            maxBuffer: 50 * 1024 * 1024
        });
    } catch (error) {
        const stderr = error.stderr ? String(error.stderr) : '';
        const stdout = error.stdout ? String(error.stdout) : '';
        const detail = (stderr || stdout || error.message || '').trim();
        const err = new Error(detail.slice(-1200) || 'FFmpeg failed');
        err.code = 'FFMPEG_ERROR';
        throw err;
    }
}

function resolveLocalVideoPath(videoUrl) {
    if (videoUrl.includes('/uploads/videos/')) {
        const filename = videoUrl.split('/uploads/videos/').pop();
        return path.join('uploads', 'videos', filename);
    }
    if (!videoUrl.startsWith('http')) {
        return videoUrl;
    }
    return null;
}

async function downloadVideo(videoUrl) {
    const https = await import('https');
    const http = await import('http');
    const tempDir = path.join('uploads', 'temp');
    if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
    }

    const tempVideoPath = path.join(tempDir, `temp-${Date.now()}.mp4`);
    const protocol = videoUrl.startsWith('https') ? https : http;
    const file = fs.createWriteStream(tempVideoPath);

    await new Promise((resolve, reject) => {
        protocol
            .get(videoUrl, (response) => {
                if (response.statusCode && response.statusCode >= 400) {
                    reject(new Error(`Failed to download video: HTTP ${response.statusCode}`));
                    return;
                }
                response.pipe(file);
                file.on('finish', () => {
                    file.close();
                    resolve();
                });
            })
            .on('error', (err) => {
                try {
                    fs.unlinkSync(tempVideoPath);
                } catch (_) {
                    /* ignore */
                }
                reject(err);
            });
    });

    return tempVideoPath;
}

function probeVideoSize(videoPath) {
    try {
        const out = execFileSync(
            FFPROBE_BIN,
            [
                '-v', 'error',
                '-select_streams', 'v:0',
                '-show_entries', 'stream=width,height',
                '-of', 'csv=p=0:s=x',
                videoPath
            ],
            { encoding: 'utf8' }
        ).trim();
        const [w, h] = out.split('x').map((n) => Number(n));
        if (w > 0 && h > 0) return { width: w, height: h };
    } catch (_) {
        /* fall through */
    }
    return { width: 1280, height: 720 };
}

/**
 * Burn captions into pixels using full-frame template overlays
 * (same fonts/layout ratios as Remotion preview).
 */
async function exportWithOverlayBurn(videoPath, captions, captionStyle, outputPath, workDir) {
    const filters = getFfmpegFilters();
    if (!filters.overlay) {
        throw new Error('NO_OVERLAY_FILTER');
    }

    const { width: videoWidth, height: videoHeight } = probeVideoSize(videoPath);
    const usable = captions
        .map((c) => ({
            text: String(c.text || '').trim(),
            start: Math.max(0, Number(c.start) || 0),
            end: Math.max(0, Number(c.end) || 0)
        }))
        .filter((c) => c.text && c.end > c.start)
        .slice(0, 80);

    if (usable.length === 0) {
        throw new Error('No valid captions to burn');
    }

    const pngMeta = [];
    let frameIndex = 0;
    const MAX_OVERLAYS = 160;

    for (let i = 0; i < usable.length; i++) {
        let keyframes = buildCaptionAnimationKeyframes(usable[i], captionStyle);

        // Keep FFmpeg input count bounded for long videos / dense captions.
        const remaining = MAX_OVERLAYS - frameIndex;
        if (keyframes.length > remaining) {
            if (remaining <= 0) break;
            // Downsample keyframes evenly
            const step = keyframes.length / remaining;
            const sampled = [];
            for (let s = 0; s < remaining; s++) {
                sampled.push(keyframes[Math.min(keyframes.length - 1, Math.floor(s * step))]);
            }
            // Fix timing to cover full cue
            const cueStart = usable[i].start;
            const cueEnd = usable[i].end;
            const cueDur = Math.max(0.05, cueEnd - cueStart);
            keyframes = sampled.map((kf, si) => ({
                ...kf,
                start: cueStart + (si / sampled.length) * cueDur,
                end: cueStart + ((si + 1) / sampled.length) * cueDur
            }));
        }

        for (const kf of keyframes) {
            const outPath = path.join(workDir, `cap-overlay-${frameIndex}.png`);
            await renderCaptionOverlayFrame({
                text: kf.text,
                style: captionStyle,
                videoWidth,
                videoHeight,
                outPath,
                progress: kf.progress
            });
            pngMeta.push({
                path: outPath,
                start: kf.start,
                end: kf.end
            });
            frameIndex += 1;
        }
    }

    const args = ['-y', '-i', videoPath];
    for (const meta of pngMeta) {
        args.push('-i', meta.path);
    }

    const filterParts = [];
    let lastLabel = '0:v';

    pngMeta.forEach((meta, i) => {
        const inputIdx = i + 1;
        const outLabel = i === pngMeta.length - 1 ? 'vout' : `v${i}`;
        // Full-frame transparent PNGs — position at 0,0 to match preview layout.
        const enable = `between(t\\,${meta.start.toFixed(3)}\\,${meta.end.toFixed(3)})`;
        filterParts.push(
            `[${lastLabel}][${inputIdx}:v]overlay=x=0:y=0:enable='${enable}'[${outLabel}]`
        );
        lastLabel = outLabel;
    });

    args.push(
        '-t', String(MAX_VIDEO_DURATION_SECONDS),
        '-filter_complex', filterParts.join(';'),
        '-map', '[vout]',
        '-map', '0:a?',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '23',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-shortest',
        outputPath
    );

    console.log('FFmpeg overlay burn-in inputs:', pngMeta.length, `${videoWidth}x${videoHeight}`);
    runFfmpeg(args);

    for (const meta of pngMeta) {
        try {
            if (fs.existsSync(meta.path)) fs.unlinkSync(meta.path);
        } catch (_) {
            /* ignore */
        }
    }

    return 'burned-overlay';
}

/**
 * Soft-embed captions as an MP4 timed-text track (works without libass).
 */
function exportWithSoftSubtitles(videoPath, srtPath, outputPath) {
    const hasAudio = (() => {
        try {
            const probe = execSync(
                `ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "${videoPath}"`,
                { encoding: 'utf8' }
            ).trim();
            return Boolean(probe);
        } catch {
            return false;
        }
    })();

    const args = [
        '-y',
        '-i', videoPath,
        '-f', 'srt',
        '-i', srtPath,
        '-t', String(MAX_VIDEO_DURATION_SECONDS),
        '-map', '0:v:0'
    ];

    if (hasAudio) {
        args.push('-map', '0:a:0');
    }

    args.push(
        '-map', '1:0',
        '-c:v', 'copy',
        '-c:a', 'copy',
        '-c:s', 'mov_text',
        '-metadata:s:s:0', 'language=eng',
        '-disposition:s:0', 'default',
        outputPath
    );

    console.log('FFmpeg soft-subtitle command:', FFMPEG_BIN, args.join(' '));
    runFfmpeg(args);
}

/**
 * Hard-burn captions into video pixels (requires libass: ass/subtitles filters).
 */
function exportWithBurnedSubtitles(videoPath, assPath, srtPath, outputPath) {
    const filters = getFfmpegFilters();

    if (filters.ass) {
        const args = [
            '-y',
            '-i', videoPath,
            '-t', String(MAX_VIDEO_DURATION_SECONDS),
            '-vf', `ass=${assPath}`,
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', '23',
            '-c:a', 'aac',
            '-b:a', '128k',
            outputPath
        ];
        console.log('FFmpeg ASS burn-in command:', FFMPEG_BIN, args.join(' '));
        runFfmpeg(args);
        return 'burned-ass';
    }

    if (filters.subtitles) {
        const style =
            "FontName=Arial,FontSize=24,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=2";
        const args = [
            '-y',
            '-i', videoPath,
            '-t', String(MAX_VIDEO_DURATION_SECONDS),
            '-vf', `subtitles=${srtPath}:force_style='${style}'`,
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', '23',
            '-c:a', 'aac',
            '-b:a', '128k',
            outputPath
        ];
        console.log('FFmpeg SRT burn-in command:', FFMPEG_BIN, args.join(' '));
        runFfmpeg(args);
        return 'burned-srt';
    }

    throw new Error('NO_BURN_FILTERS');
}

export const exportVideo = async (req, res) => {
    let srtPath = null;
    let assPath = null;
    let outputPath = null;
    let tempVideoPath = null;
    const overlayWorkDir = path.resolve('uploads', 'temp');

    try {
        const { videoUrl, videoId, captionStyle = 'kathmandu' } = req.body;

        if (!videoUrl) {
            return res.status(400).json({
                error: 'Video URL is required',
                details: 'Please provide a videoUrl in the request body'
            });
        }

        console.log('Starting video export with captions...');
        console.log('Video URL:', videoUrl);
        console.log('Caption Style:', captionStyle);

        // Prefer captions from the client (includes timeline edits).
        let captions = [];
        if (Array.isArray(req.body.captions) && req.body.captions.length > 0) {
            captions = req.body.captions;
            console.log(`Using ${captions.length} captions from request (edited)`);

            // Keep DB in sync so later exports match the UI.
            if (videoId) {
                try {
                    let captionDoc = await Caption.findOne({ videoId });
                    if (!captionDoc) {
                        captionDoc = new Caption({ videoId, captions });
                    } else {
                        captionDoc.captions = captions;
                    }
                    await captionDoc.save();
                } catch (syncError) {
                    console.warn('Failed to sync edited captions to DB:', syncError.message);
                }
            }
        } else if (videoId) {
            const captionDoc = await Caption.findOne({ videoId });
            if (captionDoc && captionDoc.captions) {
                captions = captionDoc.captions;
                console.log(`Found ${captions.length} captions in database`);
            }
        }

        if (captions.length === 0) {
            return res.status(400).json({
                error: 'No captions found',
                details: 'Please generate captions first or provide them in the request'
            });
        }

        let videoPath = resolveLocalVideoPath(videoUrl);
        if (!videoPath && videoUrl.startsWith('http')) {
            console.log('Downloading video from URL...');
            tempVideoPath = await downloadVideo(videoUrl);
            videoPath = tempVideoPath;
            console.log('Video downloaded to:', videoPath);
        }

        if (!videoPath || !fs.existsSync(videoPath)) {
            throw new Error(`Video file not found at path: ${videoPath || videoUrl}`);
        }

        console.log('Video file found:', videoPath);
        console.log('Video file size:', fs.statSync(videoPath).size, 'bytes');

        const timestamp = Date.now();
        const tempDir = path.join('uploads', 'temp');
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }

        srtPath = path.resolve(tempDir, `captions-${timestamp}.srt`);
        fs.writeFileSync(srtPath, captionsToSRT(captions), 'utf8');
        console.log('SRT file created:', srtPath);

        assPath = path.resolve(tempDir, `captions-${timestamp}.ass`);
        fs.writeFileSync(assPath, captionsToASS(captions, captionStyle), 'utf8');
        console.log('ASS file created:', assPath);

        const exportDir = path.join('uploads', 'exports');
        if (!fs.existsSync(exportDir)) {
            fs.mkdirSync(exportDir, { recursive: true });
        }
        outputPath = path.resolve(exportDir, `captioned-${timestamp}.mp4`);
        videoPath = path.resolve(videoPath);

        console.log('Starting FFmpeg encoding...');
        let mode = 'soft';

        // Prefer hard burn so downloaded video always shows captions.
        try {
            mode = await exportWithOverlayBurn(
                videoPath,
                captions,
                captionStyle,
                outputPath,
                overlayWorkDir
            );
            console.log('Video encoded with burned-in captions:', mode);
        } catch (overlayError) {
            console.warn('Overlay burn-in failed:', overlayError.message);
            try {
                mode = exportWithBurnedSubtitles(videoPath, assPath, srtPath, outputPath);
                console.log('Video encoded with burned-in captions:', mode);
            } catch (burnError) {
                console.warn(
                    'ASS/SRT burn-in unavailable/failed, using soft-embedded captions:',
                    burnError.message
                );
                exportWithSoftSubtitles(videoPath, srtPath, outputPath);
                mode = 'soft';
                console.log('Video encoded with soft-embedded mov_text captions');
            }
        }

        if (!fs.existsSync(outputPath)) {
            throw new Error('Output file was not created by FFmpeg');
        }

        console.log('Video exported successfully:', outputPath);
        console.log('Output file size:', fs.statSync(outputPath).size, 'bytes');

        const filename = path.basename(outputPath);
        // Use attachment download route so browsers prompt "Save As" instead of playing inline.
        const downloadUrl = `${req.protocol}://${req.get('host')}/api/export/download/${filename}`;

        res.json({
            success: true,
            downloadUrl,
            filename,
            size: fs.statSync(outputPath).size,
            mode,
            message:
                mode === 'soft'
                    ? 'Video exported with embedded caption track (enable captions/CC in your player)'
                    : 'Video exported successfully with burned-in captions'
        });
    } catch (error) {
        console.error('Export error:', error);

        let errorMessage = 'Failed to export video';
        let errorDetails = error.message;

        if (error.code === 'FFMPEG_ERROR' || /ffmpeg/i.test(error.message)) {
            errorMessage = 'Video encoding failed';
            errorDetails = error.message;
        } else if (/not found/i.test(error.message)) {
            errorMessage = 'Video file not found';
            errorDetails =
                'The video file could not be located. Please try uploading again.';
        }

        res.status(500).json({
            error: errorMessage,
            details: errorDetails,
            stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    } finally {
        setTimeout(() => {
            try {
                if (srtPath && fs.existsSync(srtPath)) fs.unlinkSync(srtPath);
                if (assPath && fs.existsSync(assPath)) fs.unlinkSync(assPath);
                if (tempVideoPath && fs.existsSync(tempVideoPath)) {
                    fs.unlinkSync(tempVideoPath);
                }
            } catch (cleanupError) {
                console.error('Cleanup error:', cleanupError.message);
            }
        }, 5000);
    }
};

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

        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
        );
        res.setHeader('Content-Length', fs.statSync(filepath).size);
        res.setHeader('Cache-Control', 'no-store');

        const fileStream = fs.createReadStream(filepath);
        let cleaned = false;
        const cleanupExport = () => {
            if (cleaned) return;
            cleaned = true;
            // Remove export after the client has received it (temp storage).
            setTimeout(() => {
                try {
                    if (fs.existsSync(filepath)) {
                        fs.unlinkSync(filepath);
                        console.log('Temp export deleted after download:', filename);
                    }
                } catch (cleanupError) {
                    console.warn('Export cleanup failed:', cleanupError.message);
                }
            }, 2000);
        };

        fileStream.pipe(res);
        res.on('finish', cleanupExport);
        res.on('close', cleanupExport);
        fileStream.on('error', (streamError) => {
            console.error('Download stream error:', streamError);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Download failed', details: streamError.message });
            }
        });

        console.log('Streaming file:', filename);
    } catch (error) {
        console.error('Download error:', error);
        res.status(500).json({
            error: 'Download failed',
            details: error.message
        });
    }
};
