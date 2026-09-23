import fs from 'fs';
import path from 'path';

export function safeUnlink(filePath) {
    if (!filePath) return false;
    try {
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            return true;
        }
    } catch (error) {
        console.warn('Failed to delete file:', filePath, error.message);
    }
    return false;
}

export function safeUnlinkQuiet(filePath) {
    try {
        if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) {
        /* ignore */
    }
}

/**
 * Delete files in a directory older than maxAgeMs.
 * Returns count of deleted files.
 */
export function purgeOlderThan(dirPath, maxAgeMs, { extensions = null } = {}) {
    if (!fs.existsSync(dirPath)) return 0;

    const now = Date.now();
    let deleted = 0;

    for (const name of fs.readdirSync(dirPath)) {
        if (name === '.gitkeep' || name === '.DS_Store') continue;
        if (extensions && !extensions.some((ext) => name.toLowerCase().endsWith(ext))) {
            continue;
        }

        const full = path.join(dirPath, name);
        try {
            const stat = fs.statSync(full);
            if (!stat.isFile()) continue;
            if (now - stat.mtimeMs > maxAgeMs) {
                fs.unlinkSync(full);
                deleted += 1;
            }
        } catch (error) {
            console.warn('TTL purge skipped:', full, error.message);
        }
    }

    return deleted;
}

export function resolveUploadVideoPath(filename) {
    if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
        return null;
    }
    return path.resolve('uploads', 'videos', filename);
}

export function resolveExportPath(filename) {
    if (
        !filename ||
        filename.includes('..') ||
        filename.includes('/') ||
        filename.includes('\\') ||
        !/^captioned-\d+\.mp4$/i.test(filename)
    ) {
        return null;
    }
    return path.resolve('uploads', 'exports', filename);
}
