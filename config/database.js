import mongoose from "mongoose";
import dotenv from "dotenv";

dotenv.config();

const connect = () => {
    mongoose.connect(process.env.MONGODB_URI).then(() => console.log("DB connected successfully")).catch((error) => {
        console.log("DB connection failed");
        console.error(error);
        process.exit(1);
    });
};

export default { connect };