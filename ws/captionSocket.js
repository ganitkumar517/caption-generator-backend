import { WebSocketServer } from 'ws';
import { runCaptionGeneration } from '../controllers/captionController.js';

function send(ws, payload) {
    if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
    }
}

export function setupCaptionWebSocket(server) {
    const wss = new WebSocketServer({ server, path: '/ws/captions' });

    wss.on('connection', (ws) => {
        console.log('Caption WebSocket client connected');
        let busy = false;

        send(ws, {
            type: 'ready',
            message: 'Connected. Send { type: "generate", videoUrl, videoId?, language? }'
        });

        ws.on('message', async (raw) => {
            let message;
            try {
                message = JSON.parse(String(raw));
            } catch {
                send(ws, { type: 'error', error: 'Invalid JSON message' });
                return;
            }

            if (message.type === 'ping') {
                send(ws, { type: 'pong' });
                return;
            }

            if (message.type !== 'generate') {
                send(ws, {
                    type: 'error',
                    error: 'Unknown message type',
                    details: 'Expected type "generate"'
                });
                return;
            }

            if (busy) {
                send(ws, {
                    type: 'error',
                    error: 'Generation already in progress on this connection'
                });
                return;
            }

            const { videoUrl, videoId, language = 'hi' } = message;
            if (!videoUrl) {
                send(ws, {
                    type: 'error',
                    error: 'videoUrl is required'
                });
                return;
            }

            busy = true;
            try {
                const result = await runCaptionGeneration({
                    videoUrl,
                    videoId,
                    language,
                    onProgress: (progress) => {
                        send(ws, {
                            type: 'progress',
                            ...progress
                        });
                    }
                });

                send(ws, {
                    type: 'complete',
                    success: true,
                    captions: result.captions,
                    count: result.count,
                    language: result.language,
                    provider: result.provider
                });
            } catch (error) {
                console.error('WebSocket caption generation error:', error);
                send(ws, {
                    type: 'error',
                    error: 'Failed to generate captions',
                    details: error.message
                });
            } finally {
                busy = false;
            }
        });

        ws.on('close', () => {
            console.log('Caption WebSocket client disconnected');
        });

        ws.on('error', (err) => {
            console.error('Caption WebSocket error:', err.message);
        });
    });

    console.log('Caption WebSocket ready at /ws/captions');
    return wss;
}
