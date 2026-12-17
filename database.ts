import mysql from "mysql2";
import dotenv from "dotenv";
import { getConnectionConfig } from "./scripts/dbConfig";
dotenv.config();

// JawsDB's free plan caps the account at 10 concurrent connections. mysql2 defaults to a
// pool of 10, so a busy web dyno can claim every slot and starve the release-phase
// migration, which fails the deploy. Leave headroom for it and for one-off dynos.
const connectionLimit = process.env.DB_POOL_LIMIT
    ? parseInt(process.env.DB_POOL_LIMIT)
    : 5;

const pool = mysql.createPool({ ...getConnectionConfig(), connectionLimit }).promise();

export default pool;