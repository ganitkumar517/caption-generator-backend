import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = path.resolve(__dirname, '../assets/fonts');

/** Remotion composition height — all template metrics are designed for this. */
const DESIGN_H = 1080;

let fontsReady = false;

function ensureFonts() {
    if (fontsReady) return;
    const fonts = [
        ['Anton-Regular.ttf', 'Anton'],
        ['BebasNeue-Regular.ttf', 'Bebas Neue'],
        ['Oswald-Bold.ttf', 'Oswald'],
        ['Pacifico-Regular.ttf', 'Pacifico'],
        ['NotoSans-Bold.ttf', 'Noto Sans']
    ];
    for (const [file, name] of fonts) {
        try {
            GlobalFonts.registerFromPath(path.join(FONTS_DIR, file), name);
        } catch (error) {
            console.warn(`Font register failed (${name}):`, error.message);
        }
    }
    fontsReady = true;
}

function normalizeStyle(style) {
    if (style === 'bottom-subtitle') return 'classic';
    return style || 'classic';
}

function getAccent(style) {
    switch (normalizeStyle(style)) {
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

/** Same formula as frontend getActiveWordIndex */
function activeWordIndex(wordCount, progress) {
    if (wordCount <= 0) return -1;
    const p = Math.min(0.999999, Math.max(0, progress));
    return Math.min(wordCount - 1, Math.floor(p * wordCount));
}

const ANIMATED_STYLES = new Set([
    'kathmandu',
    'dhaka',
    'mumbai',
    'welcome',
    'karaoke'
]);

/**
 * Expand a caption cue into timed keyframes so word/karaoke motion
 * matches the Remotion preview progress animation.
 */
export function buildCaptionAnimationKeyframes(caption, style) {
    const styleId = normalizeStyle(style);
    const start = Math.max(0, Number(caption.start) || 0);
    const end = Math.max(start, Number(caption.end) || 0);
    const duration = Math.max(0.05, end - start);
    const text = String(caption.text || '').trim();
    const words = splitWords(text);

    if (!ANIMATED_STYLES.has(styleId) || words.length <= 1) {
        return [{ start, end, progress: 0.45, text }];
    }

    if (styleId === 'karaoke') {
        // Smooth fill: ~10 steps/sec, capped
        const steps = Math.min(16, Math.max(6, Math.ceil(duration * 10)));
        const frames = [];
        for (let i = 0; i < steps; i++) {
            frames.push({
                start: start + (i / steps) * duration,
                end: start + ((i + 1) / steps) * duration,
                progress: (i + 0.5) / steps,
                text
            });
        }
        return frames;
    }

    // Word-highlight styles: one keyframe per word (same timing as preview)
    return words.map((_, i) => ({
        start: start + (i / words.length) * duration,
        end: start + ((i + 1) / words.length) * duration,
        progress: (i + 0.5) / words.length,
        text
    }));
}

function drawShadowedText(ctx, text, x, y, {
    fill = '#ffffff',
    glow = false,
    glowColor = fill
} = {}) {
    if (glow) {
        ctx.save();
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = 28;
        ctx.fillStyle = glowColor;
        ctx.fillText(text, x, y);
        ctx.restore();
    }
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
    ctx.restore();
}

function drawWordLine(ctx, words, centerX, y, {
    activeIdx,
    globalOffset,
    accent,
    gapEm,
    fontSize,
    fontFamily,
    glowActive = false,
    activeScale = 1
}) {
    const gapPx = fontSize * gapEm;
    const sizes = words.map((_, i) => {
        const active = globalOffset + i === activeIdx;
        return active ? Math.round(fontSize * activeScale) : fontSize;
    });
    const widths = words.map((word, i) => {
        ctx.font = `${sizes[i]}px ${fontFamily}`;
        return ctx.measureText(word).width;
    });
    const total =
        widths.reduce((a, b) => a + b, 0) + gapPx * Math.max(0, words.length - 1);
    let x = centerX - total / 2;

    words.forEach((word, i) => {
        const globalIdx = globalOffset + i;
        const active = globalIdx === activeIdx;
        ctx.font = `${sizes[i]}px ${fontFamily}`;
        drawShadowedText(ctx, word, x, y, {
            fill: active ? accent : '#ffffff',
            glow: glowActive && active,
            glowColor: accent
        });
        x += widths[i] + gapPx;
    });
}

function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

function wrapText(ctx, text, maxWidth) {
    const words = splitWords(text);
    if (words.length === 0) return [''];
    const lines = [];
    let current = '';
    for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (ctx.measureText(next).width > maxWidth && current) {
            lines.push(current);
            current = word;
        } else {
            current = next;
        }
    }
    if (current) lines.push(current);
    return lines.slice(0, 4);
}

/**
 * Render a full-frame transparent PNG matching Remotion CaptionStyleOverlay layout.
 * Design canvas is 1920x1080; metrics scale to the real video size.
 */
export async function renderCaptionOverlayFrame({
    text,
    style,
    videoWidth,
    videoHeight,
    outPath,
    progress = 0.45
}) {
    ensureFonts();

    const styleId = normalizeStyle(style);
    const accent = getAccent(styleId);
    const words = splitWords(text);
    const activeIdx = activeWordIndex(words.length, progress);
    const scale = videoHeight / DESIGN_H;
    const karaokePct = Math.min(1, Math.max(0, progress));

    const canvas = createCanvas(videoWidth, videoHeight);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, videoWidth, videoHeight);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    const cx = videoWidth / 2;

    // Subtle pop on the active word (mirrors preview scale feel)
    const popScale = 1.06;

    if (styleId === 'kathmandu') {
        const fontSize = Math.round(72 * scale);
        const bottom = 100 * scale;
        const lineHeight = fontSize * 0.95;
        const lines = [];
        for (let i = 0; i < words.length; i += 2) {
            lines.push(words.slice(i, i + 2).map((w) => w.toLowerCase()));
        }
        const blockHeight = lines.length * lineHeight;
        let y = videoHeight - bottom - blockHeight + fontSize;
        let offset = 0;
        for (const line of lines) {
            drawWordLine(ctx, line, cx, y, {
                activeIdx,
                globalOffset: offset,
                accent,
                gapEm: 0.28,
                fontSize,
                fontFamily: 'Anton',
                activeScale: popScale
            });
            offset += line.length;
            y += lineHeight;
        }
    } else if (styleId === 'dhaka') {
        const fontSize = Math.round(78 * scale);
        const bottom = 110 * scale;
        const upper = words.map((w) => w.toUpperCase());
        drawWordLine(ctx, upper, cx, videoHeight - bottom, {
            activeIdx,
            globalOffset: 0,
            accent,
            gapEm: 0.22,
            fontSize,
            fontFamily: '"Bebas Neue"',
            glowActive: true,
            activeScale: 1.08
        });
    } else if (styleId === 'mumbai') {
        const fontSize = Math.round(64 * scale);
        const bottom = 100 * scale;
        const upper = words.map((w) => w.toUpperCase());
        drawWordLine(ctx, upper, cx, videoHeight - bottom, {
            activeIdx,
            globalOffset: 0,
            accent,
            gapEm: 0.25,
            fontSize,
            fontFamily: 'Oswald',
            activeScale: popScale
        });
    } else if (styleId === 'welcome') {
        const bigIdx = activeIdx >= 0 ? activeIdx : Math.max(0, words.length - 1);
        const big = (words[bigIdx] || '').toUpperCase();
        const lead = words.filter((_, i) => i !== bigIdx).join(' ');
        const leadSize = Math.round(36 * scale);
        const bigSize = Math.round(96 * scale);
        const bottom = 90 * scale;
        const y = videoHeight - bottom;
        if (lead) {
            ctx.font = `${leadSize}px Pacifico`;
            ctx.textAlign = 'center';
            drawShadowedText(ctx, lead, cx, y - bigSize * 0.95, { fill: '#ffffff' });
            ctx.textAlign = 'left';
        }
        ctx.font = `${bigSize}px Anton`;
        ctx.textAlign = 'center';
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.7)';
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 8;
        ctx.fillStyle = '#7f1d1d';
        ctx.fillText(big, cx, y + 4);
        ctx.restore();
        ctx.fillStyle = accent;
        ctx.fillText(big, cx, y);
        ctx.textAlign = 'left';
    } else if (styleId === 'top-bar') {
        const fontSize = Math.round(36 * scale);
        const padY = 22 * scale;
        const barH = fontSize + padY * 2;
        ctx.fillStyle = 'rgba(0,0,0,0.88)';
        ctx.fillRect(0, 0, videoWidth, barH);
        ctx.fillStyle = accent;
        ctx.fillRect(0, barH, videoWidth, 3 * scale);
        ctx.font = `700 ${fontSize}px Oswald`;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(text || '').toUpperCase(), cx, padY + fontSize * 0.85);
        ctx.textAlign = 'left';
    } else if (styleId === 'karaoke') {
        const fontSize = Math.round(32 * scale);
        const bottom = 80 * scale;
        const padX = 24 * scale;
        const padY = 12 * scale;
        ctx.font = `700 ${fontSize}px "Noto Sans"`;
        const textW = ctx.measureText(text).width;
        const boxW = Math.min(videoWidth * 0.8, textW + padX * 2);
        const boxH = fontSize * 1.35 + padY * 2;
        const boxX = (videoWidth - boxW) / 2;
        const boxY = videoHeight - bottom - boxH;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        roundRect(ctx, boxX, boxY, boxW, boxH, 8 * scale);
        ctx.fill();
        ctx.fillStyle = 'rgba(56,189,248,0.35)';
        ctx.fillRect(boxX, boxY, boxW * karaokePct, boxH);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(text, cx, boxY + padY + fontSize * 0.9);
        ctx.textAlign = 'left';
    } else {
        // classic
        const fontSize = Math.round(32 * scale);
        const bottom = 80 * scale;
        const padX = 24 * scale;
        const padY = 12 * scale;
        ctx.font = `600 ${fontSize}px "Noto Sans"`;
        const maxW = videoWidth * 0.8;
        const lines = wrapText(ctx, text, maxW - padX * 2);
        const lineH = fontSize * 1.35;
        const boxH = lines.length * lineH + padY * 2;
        const textWidths = lines.map((l) => ctx.measureText(l).width);
        const boxW = Math.min(maxW, Math.max(...textWidths, 40) + padX * 2);
        const boxX = (videoWidth - boxW) / 2;
        const boxY = videoHeight - bottom - boxH;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        roundRect(ctx, boxX, boxY, boxW, boxH, 8 * scale);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        lines.forEach((line, i) => {
            ctx.fillText(line, cx, boxY + padY + fontSize * 0.9 + i * lineH);
        });
        ctx.textAlign = 'left';
    }

    fs.writeFileSync(outPath, canvas.toBuffer('image/png'));

    return {
        width: videoWidth,
        height: videoHeight,
        isFullFrame: true,
        isTopBar: styleId === 'top-bar'
    };
}
