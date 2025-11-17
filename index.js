import express from 'express';
import cors from 'cors';
import database from './config/database.js';
import videoRoutes from './routes/videoRoutes.js';
import captionRoutes from './routes/captionRoutes.js';
import exportRoutes from './routes/exportRoutes.js';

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

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});