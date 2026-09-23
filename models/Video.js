import mongoose from 'mongoose';

const videoSchema = new mongoose.Schema({
    filename: String,
    originalName: String,
    path: String,
    url: String,
    duration: Number,
    originalDuration: Number,
    trimmed: { type: Boolean, default: false },
    uploadedAt: { type: Date, default: Date.now }
});

const Video = mongoose.model('Video', videoSchema);

export default Video;

