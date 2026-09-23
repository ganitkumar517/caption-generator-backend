import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

export const MAX_VIDEO_DURATION_SECONDS = 60;

export function getVideoDurationSeconds(videoPath) {
    try {
        const output = execSync(
            `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${videoPath}"`,
            { encoding: 'utf8' }
        ).trim();
        const duration = parseFloat(output);
        if (!Number.isFinite(duration) || duration <= 0) {
            throw new Error('Invalid duration');
        }
        return duration;
    } catch (error) {
        console.error('ffprobe duration error:', error.message);
        throw new Error('Could not read video duration. Make sure FFmpeg/ffprobe is installed.');
    }
}

/**
 * Keep videos as-is when <= maxSeconds.
 * If longer, replace the file with a trimmed copy of the first maxSeconds.
 */
export function trimVideoToMaxDuration(videoPath, maxSeconds = MAX_VIDEO_DURATION_SECONDS) {
    const originalDuration = getVideoDurationSeconds(videoPath);

    if (originalDuration <= maxSeconds + 0.05) {
        return {
            path: videoPath,
            duration: originalDuration,
            originalDuration,
            trimmed: false
        };
    }

    const ext = path.extname(videoPath);
    const tempPath = videoPath.replace(new RegExp(`${ext.replace('.', '\\.')}$`), `-trim${ext}`);

    try {
        // Re-encode for accurate cut at 60s (stream copy can overshoot on keyframes)
        execSync(
            `ffmpeg -i "${videoPath}" -t ${maxSeconds} -c:v libx264 -preset veryfast -crf 23 -c:a aac -b:a 128k "${tempPath}" -y`,
            { stdio: 'ignore' }
        );

        fs.unlinkSync(videoPath);
        fs.renameSync(tempPath, videoPath);

        console.log(
            `Trimmed video from ${originalDuration.toFixed(1)}s to ${maxSeconds}s:`,
            videoPath
        );

        return {
            path: videoPath,
            duration: maxSeconds,
            originalDuration,
            trimmed: true
        };
    } catch (error) {
        if (fs.existsSync(tempPath)) {
            try { fs.unlinkSync(tempPath); } catch (_) { /* ignore */ }
        }
        console.error('Video trim error:', error.message);
        throw new Error('Failed to trim video to 60 seconds');
    }
}
