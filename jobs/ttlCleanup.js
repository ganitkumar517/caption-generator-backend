import path from 'path';
import { purgeOlderThan } from '../utils/cleanup.js';
import Video from '../models/Video.js';
import Caption from '../models/Caption.js';

// Temp working files: 1 hour
const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
// Exported MP4s (if download cleanup missed): 2 hours
const EXPORT_MAX_AGE_MS = 2 * 60 * 60 * 1000;
// Uploaded source videos (if page-unload cleanup missed): 6 hours
const VIDEO_MAX_AGE_MS = 6 * 60 * 60 * 1000;
// How often the sweeper runs
const INTERVAL_MS = 15 * 60 * 1000;

async function runTtlCleanup() {
    try {
        const tempDeleted = purgeOlderThan(path.resolve('uploads', 'temp'), TEMP_MAX_AGE_MS);
        const exportDeleted = purgeOlderThan(path.resolve('uploads', 'exports'), EXPORT_MAX_AGE_MS, {
            extensions: ['.mp4']
        });
        const videoDeleted = purgeOlderThan(path.resolve('uploads', 'videos'), VIDEO_MAX_AGE_MS, {
            extensions: ['.mp4', '.mov', '.avi', '.mkv', '.mp3']
        });

        const cutoff = new Date(Date.now() - VIDEO_MAX_AGE_MS);
        const staleVideos = await Video.find({ uploadedAt: { $lt: cutoff } }).select('_id').lean();
        const staleIds = staleVideos.map((v) => v._id);

        if (staleIds.length > 0) {
            await Caption.deleteMany({ videoId: { $in: staleIds } });
            await Video.deleteMany({ _id: { $in: staleIds } });
        }

        if (tempDeleted || exportDeleted || videoDeleted || staleIds.length) {
            console.log(
                `[ttl-cleanup] temp=${tempDeleted} exports=${exportDeleted} videos=${videoDeleted} dbVideos=${staleIds.length}`
            );
        }
    } catch (error) {
        console.error('[ttl-cleanup] failed:', error.message);
    }
}

export function startTtlCleanupJob() {
    // Run once shortly after boot, then on an interval.
    setTimeout(runTtlCleanup, 10_000);
    setInterval(runTtlCleanup, INTERVAL_MS);
    console.log(
        `[ttl-cleanup] started (videos ${VIDEO_MAX_AGE_MS / 3600000}h, exports ${EXPORT_MAX_AGE_MS / 3600000}h, temp ${TEMP_MAX_AGE_MS / 3600000}h)`
    );
}
