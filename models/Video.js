import mongoose from 'mongoose';

const videoSchema = new mongoose.Schema({
    filename: String,
    originalName: String,
    path: String,
    url: String,
    uploadedAt: { type: Date, default: Date.now }
});

const Video = mongoose.model('Video', videoSchema);

export default Video;

