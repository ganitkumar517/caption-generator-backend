import path from 'path';
import fs from 'fs';
import { execFileSync, execSync } from 'child_process';
import sharp from 'sharp';
import Caption from '../models/Caption.js';
import { MAX_VIDEO_DURATION_SECONDS } from '../utils/videoDuration.js';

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

function escapeXml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function wrapCaptionLines(text, maxChars = 36) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [''];

    const lines = [];
    let current = '';

    for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (next.length > maxChars && current) {
            lines.push(current);
            current = word;
        } else {
            current = next;
        }
    }
    if (current) lines.push(current);
    return lines.slice(0, 4);
}

function normalizeExportStyle(style) {
    if (style === 'bottom-subtitle') return 'classic';
    return style || 'classic';
}

function getStyleAccent(style) {
    switch (normalizeExportStyle(style)) {
        case 'kathmandu':
            return '#f5e642';
        case 'dhaka':
            return '#ffe566';
        case 'mumbai':
            return '#38bdf8';
        case 'welcome':
            return '#ef4444';
        case 'karaoke':
            return '#38bdf8';
        default:
            return '#ffffff';
    }
}

function splitWords(text) {
    return String(text || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

async function renderCaptionPng({ text, videoWidth, style, outPath }) {
    const styleId = normalizeExportStyle(style);
    const words = splitWords(text);
    const accent = getStyleAccent(styleId);
    const highlightIdx = words.length > 1 ? Math.floor(words.length / 2) : 0;

    // --- Kalakar-like stacked / accent templates ---
    if (styleId === 'kathmandu' || styleId === 'dhaka' || styleId === 'mumbai') {
        const isDhaka = styleId === 'dhaka';
        const isKathmandu = styleId === 'kathmandu';
        const fontSize = Math.max(
            isDhaka ? 42 : 36,
            Math.round(videoWidth * (isDhaka ? 0.07 : 0.055))
        );
        const lineHeight = Math.round(fontSize * (isKathmandu ? 0.95 : 1.05));
        const fontFamily = isDhaka
            ? "Impact, 'Arial Black', Helvetica, sans-serif"
            : isKathmandu
              ? "Impact, 'Arial Black', Helvetica, sans-serif"
              : "Arial, Helvetica, sans-serif";
        const transform = isDhaka || styleId === 'mumbai' ? 'uppercase' : 'lowercase';

        const lines = [];
        if (isKathmandu) {
            for (let i = 0; i < words.length; i += 2) {
                lines.push(words.slice(i, i + 2));
            }
        } else {
            lines.push(words);
        }

        let wordOffset = 0;
        const textRows = [];
        let maxChars = 4;
        lines.forEach((lineWords, li) => {
            const y = Math.round(fontSize + li * lineHeight);
            const spans = lineWords
                .map((word, wi) => {
                    const globalIdx = wordOffset + wi;
                    const fill = globalIdx === highlightIdx ? accent : '#ffffff';
                    const glow =
                        isDhaka && globalIdx === highlightIdx
                            ? `filter: url(#glow);`
                            : '';
                    return `<tspan fill="${fill}" style="${glow}">${escapeXml(word)}${wi < lineWords.length - 1 ? ' ' : ''}</tspan>`;
                })
                .join('');
            wordOffset += lineWords.length;
            maxChars = Math.max(maxChars, lineWords.join(' ').length);
            textRows.push(
                `<text x="50%" y="${y}" text-anchor="middle" font-size="${fontSize}" font-weight="900" font-family="${fontFamily}" letter-spacing="${isDhaka ? '2' : '1'}">${spans}</text>`
            );
        });

        const canvasWidth = Math.min(
            Math.round(videoWidth * 0.94),
            Math.max(120, Math.ceil(maxChars * fontSize * 0.58))
        );
        const canvasHeight = Math.round(lines.length * lineHeight + fontSize * 0.4);

        const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="4" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>
  <g style="text-transform:${transform}">
    ${textRows.join('\n    ')}
  </g>
</svg>`;

        await sharp(Buffer.from(svg)).png().toFile(outPath);
        return { width: canvasWidth, height: canvasHeight, isTopBar: false };
    }

    if (styleId === 'welcome') {
        const big = words[highlightIdx] || words[words.length - 1] || text;
        const lead = words.filter((_, i) => i !== words.indexOf(big)).join(' ') ||
            words.slice(0, -1).join(' ');
        const bigSize = Math.max(48, Math.round(videoWidth * 0.09));
        const leadSize = Math.max(22, Math.round(videoWidth * 0.03));
        const canvasWidth = Math.min(
            Math.round(videoWidth * 0.9),
            Math.max(160, Math.ceil(String(big).length * bigSize * 0.62))
        );
        const canvasHeight = leadSize + bigSize + 28;

        const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">
  ${lead ? `<text x="50%" y="${leadSize}" text-anchor="middle" fill="#ffffff" font-size="${leadSize}" font-family="Georgia, 'Times New Roman', serif" font-style="italic">${escapeXml(lead)}</text>` : ''}
  <text x="50%" y="${leadSize + bigSize + 4}" text-anchor="middle" fill="${accent}" font-size="${bigSize}" font-weight="900" font-family="Impact, 'Arial Black', Helvetica, sans-serif" letter-spacing="2">${escapeXml(String(big).toUpperCase())}</text>
</svg>`;

        await sharp(Buffer.from(svg)).png().toFile(outPath);
        return { width: canvasWidth, height: canvasHeight, isTopBar: false };
    }

    // --- Classic / top-bar / karaoke boxed styles ---
    const lines = wrapCaptionLines(text, Math.max(24, Math.floor(videoWidth / 28)));
    const fontSize = Math.max(28, Math.round(videoWidth * 0.035));
    const lineHeight = Math.round(fontSize * 1.35);
    const padX = Math.round(fontSize * 0.9);
    const padY = Math.round(fontSize * 0.55);
    const radius = Math.round(fontSize * 0.35);
    const textBlockHeight = lines.length * lineHeight;
    const barHeight = textBlockHeight + padY * 2;
    const estimatedTextWidth = Math.max(
        ...lines.map((line) => Math.ceil(line.length * fontSize * 0.55)),
        40
    );
    const contentWidth = Math.min(
        Math.round(videoWidth * 0.88),
        estimatedTextWidth + padX * 2
    );
    const isTopBar = styleId === 'top-bar';
    const canvasWidth = isTopBar ? videoWidth : contentWidth;
    const canvasHeight = isTopBar ? barHeight + 6 : barHeight;
    const bg = isTopBar ? 'rgba(0,0,0,0.85)' : 'rgba(0,0,0,0.75)';
    const karaokeAccent = styleId === 'karaoke' ? '#38bdf8' : null;

    const textNodes = lines
        .map((line, i) => {
            const y = padY + fontSize + i * lineHeight;
            return `<text x="50%" y="${y}" text-anchor="middle" fill="#ffffff" font-size="${fontSize}" font-weight="700" font-family="Arial, Helvetica, 'Noto Sans', 'Noto Sans Devanagari', 'Devanagari Sangam MN', sans-serif">${escapeXml(line)}</text>`;
        })
        .join('');

    const svg = isTopBar
        ? `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">
  <rect width="100%" height="${barHeight}" fill="${bg}"/>
  <rect y="${barHeight}" width="100%" height="6" fill="rgba(56,189,248,0.85)"/>
  ${textNodes}
</svg>`
        : `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="100%" height="100%" rx="${radius}" ry="${radius}" fill="${bg}"/>
  ${karaokeAccent ? `<rect x="0" y="0" width="8" height="100%" fill="${karaokeAccent}"/>` : ''}
  ${textNodes}
</svg>`;

    await sharp(Buffer.from(svg)).png().toFile(outPath);

    return {
        width: canvasWidth,
        height: canvasHeight,
        isTopBar
    };
}

/**
 * Burn captions into pixels using PNG overlays (works when libass is missing).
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
    for (let i = 0; i < usable.length; i++) {
        const outPath = path.join(workDir, `cap-overlay-${i}.png`);
        const meta = await renderCaptionPng({
            text: usable[i].text,
            videoWidth,
            style: captionStyle,
            outPath
        });
        pngMeta.push({ ...meta, path: outPath, start: usable[i].start, end: usable[i].end });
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
        const x = meta.isTopBar ? 0 : '(W-w)/2';
        const y = meta.isTopBar
            ? 0
            : Math.max(20, Math.round(videoHeight * 0.88 - meta.height));
        const enable = `between(t\\,${meta.start.toFixed(3)}\\,${meta.end.toFixed(3)})`;
        filterParts.push(
            `[${lastLabel}][${inputIdx}:v]overlay=x=${x}:y=${y}:enable='${enable}'[${outLabel}]`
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

    console.log('FFmpeg overlay burn-in inputs:', pngMeta.length);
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
