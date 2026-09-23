import express from 'express';
import cors from 'cors';
import http from 'http';
import database from './config/database.js';
import videoRoutes from './routes/videoRoutes.js';
import captionRoutes from './routes/captionRoutes.js';
import exportRoutes from './routes/exportRoutes.js';
import { setupCaptionWebSocket } from './ws/captionSocket.js';
import { startTtlCleanupJob } from './jobs/ttlCleanup.js';

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static('uploads'));

// MongoDB Connection
database.connect();

// Routes
app.use('/api/videos', videoRoutes);
app.use('/api/captions', captionRoutes);
app.use('/api/export', exportRoutes);

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
});

const server = http.createServer(app);
setupCaptionWebSocket(server);

server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Caption WebSocket: ws://localhost:${PORT}/ws/captions`);
    startTtlCleanupJob();
});
