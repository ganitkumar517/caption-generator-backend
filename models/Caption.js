import mongoose from 'mongoose';

const captionSchema = new mongoose.Schema({
    videoId: { type: mongoose.Schema.Types.ObjectId, ref: 'Video' },
    captions: [{
        id: String,
        start: Number,
        end: Number,
        text: String
    }],
    createdAt: { type: Date, default: Date.now }
});

const Caption = mongoose.model('Caption', captionSchema);

export default Caption;

