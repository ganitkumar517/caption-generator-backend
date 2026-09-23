import Caption from '../models/Caption.js';
import fetch from 'node-fetch';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { MAX_VIDEO_DURATION_SECONDS } from '../utils/videoDuration.js';

// Extract audio from video using ffmpeg (first 60s max)
async function extractAudio(videoPath) {
    const audioPath = videoPath.replace(path.extname(videoPath), '.mp3');

    try {
        // Check if ffmpeg is available
        execSync('ffmpeg -version', { stdio: 'ignore' });

        // Extract audio - optimized for Whisper API (24kHz, mono), capped at 60s
        execSync(
            `ffmpeg -i "${videoPath}" -t ${MAX_VIDEO_DURATION_SECONDS} -vn -ar 24000 -ac 1 -acodec libmp3lame -b:a 64k "${audioPath}" -y`,
            { stdio: 'ignore' }
        );

        console.log('Audio extracted successfully (max', MAX_VIDEO_DURATION_SECONDS, 's):', audioPath);
        return audioPath;
    } catch (error) {
        console.error('FFmpeg error:', error.message);
        throw new Error('FFmpeg not available or audio extraction failed');
    }
}

// Supported caption output languages
// `hinglish` = Hindi meaning written in English/Roman letters (e.g. "kese ho bhai?")
const SUPPORTED_LANGUAGES = {
    hi: 'hi',
    hinglish: 'hinglish',
    en: 'en',
    es: 'es',
    fr: 'fr',
    de: 'de',
    pt: 'pt',
};

const CAPTION_WINDOW_MS = 2800; // target ~2.8s per on-screen line
const MAX_WORDS_PER_CAPTION = 8;
const MAX_WORD_DURATION_MS = 1200; // clamp runaway ASR word lengths
const GAP_SPLIT_MS = 700; // new line if silence/gap between words

function hasDevanagari(text = '') {
    return /[\u0900-\u097F]/.test(String(text));
}

function sanitizeCaptionText(text = '') {
    return String(text)
        .replace(/[\u0900-\u097F]/g, '')
        .replace(/[_*#~`^|\\/<>[\]{}]/g, ' ')
        .replace(/[^\w\s.,!?'-]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

// Last-resort Devanagari → Roman so Hinglish mode never leaks Hindi script
function transliterateDevanagariToRoman(text = '') {
    if (!text || !hasDevanagari(text)) {
        return sanitizeCaptionText(text);
    }

    const vowels = {
        'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo',
        'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au'
    };
    const matras = {
        'ा': 'aa', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u',
        'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au',
        'ं': 'n', 'ँ': 'n', 'ः': 'h'
    };
    const consonants = {
        'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
        'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
        'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
        'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
        'प': 'p', 'फ': 'f', 'ब': 'b', 'भ': 'bh', 'म': 'm',
        'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v',
        'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
        'क़': 'q', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'd', 'ढ़': 'dh', 'फ़': 'f'
    };

    let out = '';
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const next = chars[i + 1];
        if (vowels[ch]) {
            out += vowels[ch];
            continue;
        }
        if (consonants[ch]) {
            out += consonants[ch];
            if (next === '्') {
                i += 1;
            } else if (next && matras[next] !== undefined) {
                out += matras[next];
                i += 1;
            } else {
                out += 'a';
            }
            continue;
        }
        if (matras[ch] !== undefined) {
            out += matras[ch];
            continue;
        }
        if (ch === '्') continue;
        out += ch;
    }

    return sanitizeCaptionText(out);
}

function isUsableHinglish(source = '', output = '') {
    if (!output || hasDevanagari(output)) return false;
    const cleaned = sanitizeCaptionText(output);
    if (!cleaned) return false;
    return !isCollapsedHinglish(source, cleaned);
}

function isCollapsedHinglish(source = '', output = '') {
    const src = String(source).replace(/\s+/g, '');
    const out = String(output).replace(/\s+/g, '');
    if (!src || src.length < 6) return false;
    return out.length > 0 && out.length < Math.max(6, Math.floor(src.length * 0.35));
}

function parseHinglishJsonArray(content, expectedLength) {
    const raw = String(content || '').trim();
    if (!raw) {
        throw new Error('Hinglish AI returned empty content');
    }

    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fence ? fence[1] : raw).trim();

    const tryParse = (text) => {
        let parsed = JSON.parse(text);
        if (
            Array.isArray(parsed) &&
            parsed.length === 1 &&
            Array.isArray(parsed[0])
        ) {
            parsed = parsed[0];
        }
        if (!Array.isArray(parsed)) {
            throw new Error('Hinglish AI response was not an array');
        }
        if (parsed.length !== expectedLength) {
            throw new Error(
                `Hinglish AI returned ${parsed.length} lines, expected ${expectedLength}`
            );
        }
        // Keep raw strings (may include Devanagari) — caller validates
        return parsed.map((line) => String(line || '').trim());
    };

    const arrayMatch = candidate.match(/\[[\s\S]*\]/);
    if (arrayMatch) {
        try {
            return tryParse(arrayMatch[0]);
        } catch (_) {
            // continue
        }
    }

    const quoted = [...candidate.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => {
        try {
            return JSON.parse(`"${m[1]}"`);
        } catch {
            return m[1];
        }
    });
    if (quoted.length === expectedLength) {
        return quoted.map((line) => String(line || '').trim());
    }

    const plainLines = candidate
        .split(/\n+/)
        .map((line) => line.replace(/^\s*[-*\d.)]+\s*/, '').trim())
        .filter(Boolean)
        .map((line) => line.replace(/^["']|["']$/g, ''));

    if (plainLines.length === expectedLength) {
        return plainLines;
    }

    throw new Error(
        `Hinglish AI did not return valid JSON array (got: ${candidate.slice(0, 80)}...)`
    );
}

async function hinglishBatchViaAI(lines, apiKey, model) {
    const response = await fetch('https://llm-gateway.assemblyai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
            authorization: apiKey,
            'content-type': 'application/json'
        },
        body: JSON.stringify({
            model,
            max_tokens: 4000,
            temperature: 0.1,
            messages: [
                {
                    role: 'system',
                    content: `Convert Hindi caption lines into Hinglish.

Hinglish = Hindi meaning written ONLY with A-Z English/Roman letters (like chat: "kese ho bhai?").

STRICT:
- Return ONLY a JSON array of strings
- Exactly one output per input, same order
- NEVER use Devanagari / Hindi script (क ख ग ...). If you output Hindi letters, the answer is wrong.
- Keep full meaning of each line
- Keep English names: Superman, Lex Luthor, Earth, space`
                },
                {
                    role: 'user',
                    content: `Convert these ${lines.length} lines to Hinglish Roman script only.\n${JSON.stringify(lines)}\n\nJSON array of exactly ${lines.length} strings:`
                }
            ]
        })
    });

    const data = await response.json();
    if (!response.ok) {
        const detail =
            data.message ||
            data.error?.message ||
            data.metadata?.errors?.[0] ||
            (typeof data.error === 'string' ? data.error : null) ||
            `HTTP ${response.status}`;
        throw new Error(`${model}: ${detail}`);
    }

    const content = data.choices?.[0]?.message?.content || '';
    console.log('Hinglish AI batch ok:', model, '| lines:', lines.length, '| request_id:', data.request_id);
    return parseHinglishJsonArray(content, lines.length);
}

async function hinglishSingleLineViaAI(line, apiKey, model) {
    const response = await fetch('https://llm-gateway.assemblyai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
            authorization: apiKey,
            'content-type': 'application/json'
        },
        body: JSON.stringify({
            model,
            max_tokens: 400,
            temperature: 0.1,
            messages: [
                {
                    role: 'system',
                    content: 'Convert Hindi to Hinglish using ONLY English letters (a-z). NEVER use Devanagari script. Keep full meaning. Reply with only the Hinglish text.'
                },
                { role: 'user', content: line }
            ]
        })
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.message || 'single-line hinglish failed');
    }

    return String(data.choices?.[0]?.message?.content || '').trim();
}

async function forceHinglishLine(sourceLine, apiKey, model) {
    // Try AI up to 2 times for Roman-only output
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const raw = await hinglishSingleLineViaAI(sourceLine, apiKey, model);
            if (isUsableHinglish(sourceLine, raw)) {
                return sanitizeCaptionText(raw);
            }
            console.warn(
                `Hinglish line still invalid (devanagari/collapsed), attempt ${attempt + 1}`
            );
        } catch (error) {
            console.warn(`Hinglish line attempt ${attempt + 1} failed:`, error.message);
        }
    }

    // Never leak Devanagari in hinglish mode
    return transliterateDevanagariToRoman(sourceLine);
}

async function convertLinesLineByLine(lines, apiKey, model) {
    const polished = [];
    for (let i = 0; i < lines.length; i++) {
        const out = await forceHinglishLine(lines[i], apiKey, model);
        polished.push(out);
        console.log(`Hinglish line ${i + 1}/${lines.length} ok`);
    }
    return polished;
}

// Convert Hindi caption lines → natural Hinglish using AssemblyAI LLM Gateway
async function hinglishLinesViaAI(lines, apiKey, onProgress = () => {}) {
    const model = 'qwen3.5-4b-32k-fast';
    const batchSize = 6;
    const polished = [];
    const totalBatches = Math.max(1, Math.ceil(lines.length / batchSize));

    for (let i = 0; i < lines.length; i += batchSize) {
        const batchIndex = Math.floor(i / batchSize) + 1;
        const batch = lines.slice(i, i + batchSize);
        let batchResult;

        const batchPercent = 72 + Math.round((batchIndex / totalBatches) * 18);
        onProgress({
            stage: 'hinglish',
            percent: batchPercent,
            message: `Converting to Hinglish (batch ${batchIndex}/${totalBatches})...`
        });

        try {
            batchResult = await hinglishBatchViaAI(batch, apiKey, model);
        } catch (batchError) {
            console.warn(
                `Hinglish batch ${batchIndex} failed (${batchError.message}). Falling back to line-by-line...`
            );
            onProgress({
                stage: 'hinglish',
                percent: batchPercent,
                message: `Batch ${batchIndex} retrying line-by-line...`
            });
            batchResult = await convertLinesLineByLine(batch, apiKey, model);
        }

        for (let j = 0; j < batch.length; j++) {
            let out = batchResult[j] || '';

            // Reject Devanagari / empty / collapsed — force Roman Hinglish
            if (!isUsableHinglish(batch[j], out)) {
                console.warn(
                    `Line ${i + j} not valid Hinglish (devanagari/empty/collapsed). Forcing conversion...`
                );
                out = await forceHinglishLine(batch[j], apiKey, model);
            } else {
                out = sanitizeCaptionText(out);
            }

            polished.push(out);
        }
    }

    // Final safety pass: never return Devanagari in hinglish mode
    return polished.map((line, index) =>
        hasDevanagari(line)
            ? transliterateDevanagariToRoman(lines[index])
            : sanitizeCaptionText(line) || transliterateDevanagariToRoman(lines[index])
    );
}

async function captionsToHinglish(captions = [], apiKey, onProgress = () => {}) {
    if (!captions.length) return captions;

    console.log('Converting captions to Hinglish with AI...', captions.length, 'lines');
    onProgress({
        stage: 'hinglish',
        percent: 72,
        message: `Converting ${captions.length} lines to Hinglish with AI...`
    });

    const polished = await hinglishLinesViaAI(
        captions.map((c) => c.text),
        apiKey,
        onProgress
    );

    return captions.map((caption, index) => ({
        ...caption,
        text: polished[index] || transliterateDevanagariToRoman(caption.text)
    }));
}

/**
 * Normalize AssemblyAI word timings:
 * - detect seconds vs milliseconds
 * - clamp absurdly long word durations (fixes 15s "Superman" gaps)
 */
function normalizeWords(words = []) {
    if (!words.length) return [];

    const maxEnd = Math.max(...words.map((w) => Number(w.end) || 0));
    // If the furthest word ends before ~500, timestamps are almost certainly in seconds
    const scale = maxEnd > 0 && maxEnd <= 500 ? 1000 : 1;

    return words
        .map((word) => {
            let start = (Number(word.start) || 0) * scale;
            let end = (Number(word.end) || start) * scale;
            if (end < start) end = start + 120;
            if (end - start > MAX_WORD_DURATION_MS) {
                end = start + MAX_WORD_DURATION_MS;
            }
            return {
                text: (word.text || '').trim(),
                start,
                end
            };
        })
        .filter((w) => w.text)
        .sort((a, b) => a.start - b.start);
}

// Build short timed caption lines from word-level timestamps
function wordsToCaptions(words = []) {
    const normalized = normalizeWords(words);
    if (!normalized.length) return [];

    const captions = [];
    let current = null;
    let wordsInCurrent = 0;

    for (const word of normalized) {
        const wordStart = word.start;
        const wordEnd = word.end;
        const text = word.text;

        const gapFromPrevious = current
            ? wordStart - current.end * 1000
            : 0;
        const durationIfAdded = current
            ? wordEnd - current._windowStart
            : 0;

        const needsNewCaption =
            !current ||
            wordsInCurrent >= MAX_WORDS_PER_CAPTION ||
            durationIfAdded >= CAPTION_WINDOW_MS ||
            wordStart - current._windowStart >= CAPTION_WINDOW_MS ||
            gapFromPrevious >= GAP_SPLIT_MS;

        if (needsNewCaption) {
            if (current) {
                delete current._windowStart;
                captions.push(current);
            }
            current = {
                id: `caption-${captions.length}`,
                start: wordStart / 1000,
                end: wordEnd / 1000,
                text,
                _windowStart: wordStart
            };
            wordsInCurrent = 1;
        } else {
            current.text += ` ${text}`;
            current.end = wordEnd / 1000;
            wordsInCurrent += 1;
        }
    }

    if (current) {
        delete current._windowStart;
        captions.push(current);
    }

    // Final safety: split any caption still longer than ~3.5s by text chunks
    return flattenLongCaptions(captions, 3.5);
}

function flattenLongCaptions(captions, maxSeconds = 3.5) {
    const result = [];

    for (const caption of captions) {
        const duration = caption.end - caption.start;
        if (duration <= maxSeconds + 0.05) {
            result.push({
                ...caption,
                id: `caption-${result.length}`
            });
            continue;
        }

        const parts = caption.text.split(/\s+/).filter(Boolean);
        if (parts.length <= 1) {
            // Single token with bad timing — clamp duration
            result.push({
                id: `caption-${result.length}`,
                start: caption.start,
                end: Math.min(caption.end, caption.start + maxSeconds),
                text: caption.text
            });
            continue;
        }

        const chunks = Math.ceil(duration / maxSeconds);
        const wordsPerChunk = Math.ceil(parts.length / chunks);

        for (let i = 0; i < chunks; i++) {
            const slice = parts.slice(i * wordsPerChunk, (i + 1) * wordsPerChunk);
            if (!slice.length) continue;
            const start = caption.start + (duration * i) / chunks;
            const end = caption.start + (duration * (i + 1)) / chunks;
            result.push({
                id: `caption-${result.length}`,
                start,
                end,
                text: slice.join(' ')
            });
        }
    }

    return result;
}

// Map a full translated transcript onto already-timed caption slots (keeps 1-line-at-a-time sync)
function applyTranslationToTimedCaptions(timedCaptions, translatedText) {
    if (!translatedText || !timedCaptions.length) return timedCaptions;

    const cleaned = translatedText.replace(/\s+/g, ' ').trim();
    if (!cleaned) return timedCaptions;

    const totalOrigLen = timedCaptions.reduce((sum, c) => sum + (c.text?.length || 1), 0);
    let cursor = 0;

    return timedCaptions.map((caption, index) => {
        const share = (caption.text?.length || 1) / totalOrigLen;
        const isLast = index === timedCaptions.length - 1;
        let end = isLast
            ? cleaned.length
            : Math.min(
                cleaned.length,
                cursor + Math.max(1, Math.round(cleaned.length * share))
            );

        // Prefer splitting on spaces / punctuation so lines stay readable
        if (!isLast) {
            const slice = cleaned.slice(cursor, Math.min(cleaned.length, end + 24));
            const punctMatch = slice.match(/^[\s\S]*?[.!?…](?=\s|$)/);
            const spaceIdx = cleaned.lastIndexOf(' ', end);
            if (punctMatch && punctMatch[0].length > 0 && punctMatch[0].length < slice.length) {
                end = cursor + punctMatch[0].length;
            } else if (spaceIdx > cursor) {
                end = spaceIdx;
            }
        }

        const text = cleaned.slice(cursor, end).trim();
        cursor = end;

        return {
            ...caption,
            text: text || caption.text
        };
    });
}

function normalizeLang(code = '') {
    return String(code).toLowerCase().split(/[_-]/)[0];
}

// Auto-detect spoken language, then produce captions in the selected output style/language
async function generateCaptionsAssemblyAI(audioPath, targetLanguage = 'hi', onProgress = () => {}) {
    const ASSEMBLY_AI_KEY = process.env.ASSEMBLYAI_API_KEY;

    if (!ASSEMBLY_AI_KEY) {
        throw new Error('AssemblyAI API key not configured');
    }

    const isHinglish = targetLanguage === 'hinglish';
    // Hinglish is Hindi meaning in Roman letters — always run Hindi speech model first
    const assemblyTarget = isHinglish ? 'hi' : (SUPPORTED_LANGUAGES[targetLanguage] || 'hi');

    try {
        onProgress({
            stage: 'upload_audio',
            percent: 30,
            message: 'Uploading audio to AssemblyAI...'
        });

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

        const uploadResult = await uploadResponse.json();
        if (!uploadResponse.ok || !uploadResult.upload_url) {
            throw new Error(uploadResult.error || 'Failed to upload audio to AssemblyAI');
        }

        const { upload_url } = uploadResult;

        onProgress({
            stage: 'transcribing',
            percent: 40,
            message: 'Starting transcription...'
        });

        // Step 2: Build transcript request
        // - Hindi / Hinglish: force Hindi model (Devanagari source text)
        // - Other languages: detect speech + translate to caption language
        const transcriptBody = {
            audio_url: upload_url,
            punctuate: true,
            format_text: true
        };

        if (targetLanguage === 'hi' || isHinglish) {
            transcriptBody.language_code = 'hi';
        } else {
            transcriptBody.language_detection = true;
            transcriptBody.speaker_labels = true;
            transcriptBody.speech_understanding = {
                request: {
                    translation: {
                        target_languages: [assemblyTarget],
                        formal: false,
                        match_original_utterance: true
                    }
                }
            };
        }

        const transcriptResponse = await fetch('https://api.assemblyai.com/v2/transcript', {
            method: 'POST',
            headers: {
                'authorization': ASSEMBLY_AI_KEY,
                'content-type': 'application/json'
            },
            body: JSON.stringify(transcriptBody)
        });

        const transcript = await transcriptResponse.json();
        if (!transcriptResponse.ok || !transcript.id) {
            throw new Error(transcript.error || 'Failed to start transcription');
        }

        const transcriptId = transcript.id;
        console.log(
            'AssemblyAI transcript started:',
            transcriptId,
            '| caption mode:',
            targetLanguage,
            isHinglish ? '(romanized hinglish)' : ''
        );

        // Step 3: Poll for completion
        let result;
        let pollTick = 0;
        while (true) {
            pollTick += 1;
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
                throw new Error(result.error || 'Transcription failed');
            }

            const pollPercent = Math.min(65, 42 + pollTick * 3);
            onProgress({
                stage: 'transcribing',
                percent: pollPercent,
                message: `Transcribing audio... (${result.status || 'processing'})`
            });

            await new Promise(resolve => setTimeout(resolve, 3000));
        }

        console.log(
            'AssemblyAI completed. Detected speech language:',
            result.language_code,
            '| words:',
            result.words?.length || 0,
            '| translated_texts keys:',
            result.translated_texts ? Object.keys(result.translated_texts) : []
        );

        if (!Array.isArray(result.words) || result.words.length === 0) {
            throw new Error('No word-level timestamps returned from transcription');
        }

        onProgress({
            stage: 'building',
            percent: 68,
            message: 'Building timed caption lines...'
        });

        // Always build short timed lines from words (same as Hindi)
        let timedCaptions = wordsToCaptions(result.words)
            .filter((caption) => caption.start < MAX_VIDEO_DURATION_SECONDS)
            .map((caption) => {
                const start = caption.start;
                let end = Math.min(caption.end, MAX_VIDEO_DURATION_SECONDS);
                // Avoid zero-length captions (e.g. start === end)
                if (end <= start) {
                    end = Math.min(start + 1.2, MAX_VIDEO_DURATION_SECONDS);
                }
                return { ...caption, start, end };
            })
            .filter((caption) => caption.text && caption.text.trim());

        const lastEnd = timedCaptions[timedCaptions.length - 1]?.end || 0;
        console.log(
            'Caption segments:',
            timedCaptions.length,
            '| coverage:',
            `${timedCaptions[0]?.start?.toFixed?.(2) || 0}s → ${lastEnd.toFixed(2)}s`,
            '| avg duration:',
            timedCaptions.length
                ? (lastEnd / timedCaptions.length).toFixed(2) + 's'
                : 'n/a'
        );

        // Hindi → keep Devanagari as-is
        if (targetLanguage === 'hi') {
            console.log('Using Hindi (Devanagari) word-timed captions');
            return timedCaptions;
        }

        // Hinglish → AI conversion to Roman Hinglish (no hardcoded dictionaries)
        if (isHinglish) {
            console.log('Converting Hindi captions to Hinglish with AI');
            return await captionsToHinglish(timedCaptions, ASSEMBLY_AI_KEY, onProgress);
        }

        // Other languages → remap translation onto timed slots
        const detectedLang = normalizeLang(result.language_code);
        const targetLang = normalizeLang(assemblyTarget);
        const translatedFullText = result.translated_texts?.[assemblyTarget] || '';

        if (detectedLang === targetLang || !translatedFullText) {
            console.log('Using original word-timed captions (no translation remap needed)');
            return timedCaptions;
        }

        onProgress({
            stage: 'translating',
            percent: 80,
            message: 'Mapping translated captions to timings...'
        });

        console.log('Remapping translation onto', timedCaptions.length, 'timed caption lines');
        return applyTranslationToTimedCaptions(timedCaptions, translatedFullText);

    } catch (error) {
        console.error('AssemblyAI error:', error);
        throw error;
    }
}

/**
 * Shared caption generation pipeline used by HTTP + WebSocket.
 */
export async function runCaptionGeneration({
    videoUrl,
    videoId,
    language = 'hi',
    onProgress = () => {}
}) {
    let audioPath = null;
    let videoPath = null;

    try {
        if (!videoUrl) {
            throw new Error('Video URL is required');
        }

        if (language && !SUPPORTED_LANGUAGES[language]) {
            throw new Error(`Unsupported language. Supported: ${Object.keys(SUPPORTED_LANGUAGES).join(', ')}`);
        }

        console.log('Starting caption generation for:', videoUrl, '| caption language:', language);
        onProgress({
            stage: 'started',
            percent: 5,
            message: 'Starting caption generation...'
        });

        // Handle video file path
        if (videoUrl.startsWith('http')) {
            onProgress({
                stage: 'download',
                percent: 12,
                message: 'Downloading video...'
            });
            console.log('Downloading video from URL...');
            const videoResponse = await fetch(videoUrl);

            if (!videoResponse.ok) {
                throw new Error(`Failed to download video: ${videoResponse.statusText}`);
            }

            const videoBuffer = await videoResponse.buffer();
            videoPath = path.join('uploads', 'temp', `video-${Date.now()}.mp4`);

            const tempDir = path.join('uploads', 'temp');
            if (!fs.existsSync(tempDir)) {
                fs.mkdirSync(tempDir, { recursive: true });
            }

            fs.writeFileSync(videoPath, videoBuffer);
            console.log('Video downloaded to:', videoPath);
        } else {
            videoPath = videoUrl.replace(/^.*\/uploads\//, 'uploads/');
            console.log('Using local video file:', videoPath);
        }

        if (!fs.existsSync(videoPath)) {
            throw new Error('Video file not found at path: ' + videoPath);
        }

        onProgress({
            stage: 'extract_audio',
            percent: 22,
            message: 'Extracting audio (max 60s)...'
        });
        console.log('Extracting audio from video...');
        audioPath = await extractAudio(videoPath);

        const captions = await generateCaptionsAssemblyAI(audioPath, language, onProgress);

        if (videoId) {
            onProgress({
                stage: 'saving',
                percent: 94,
                message: 'Saving captions...'
            });
            console.log('Saving captions to database...');
            await Caption.findOneAndUpdate(
                { videoId },
                { videoId, captions, language },
                { upsert: true, new: true }
            );
            console.log('Captions saved to database');
        }

        onProgress({
            stage: 'complete',
            percent: 100,
            message: `Generated ${captions.length} caption segments`
        });

        return {
            success: true,
            captions,
            count: captions.length,
            language,
            provider: 'assemblyai'
        };
    } finally {
        if (audioPath && fs.existsSync(audioPath)) {
            try {
                fs.unlinkSync(audioPath);
                console.log('Cleaned up audio file:', audioPath);
            } catch (cleanupError) {
                console.error('Cleanup error for audio:', cleanupError.message);
            }
        }

        if (videoPath && videoPath.includes('/temp/') && fs.existsSync(videoPath)) {
            try {
                fs.unlinkSync(videoPath);
                console.log('Cleaned up video file:', videoPath);
            } catch (cleanupError) {
                console.error('Cleanup error for video:', cleanupError.message);
            }
        }
    }
}

export const generateCaptions = async (req, res) => {
    try {
        const { videoUrl, videoId, language = 'hi' } = req.body;

        if (!videoUrl) {
            return res.status(400).json({
                error: 'Video URL is required',
                details: 'Please provide a videoUrl in the request body'
            });
        }

        if (language && !SUPPORTED_LANGUAGES[language]) {
            return res.status(400).json({
                error: 'Unsupported language',
                details: `Supported languages: ${Object.keys(SUPPORTED_LANGUAGES).join(', ')}`
            });
        }

        const result = await runCaptionGeneration({ videoUrl, videoId, language });
        res.json(result);
    } catch (error) {
        console.error('Caption generation error:', error);

        let errorMessage = 'Failed to generate captions';
        let errorDetails = error.message;

        if (error.message.includes('API key') || error.message.includes('AssemblyAI')) {
            errorMessage = 'AssemblyAI API key not configured';
            errorDetails = 'Please add ASSEMBLYAI_API_KEY to your .env file';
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