import { AsyncLocalStorage } from "node:async_hooks";
import mysql from "mysql2";
import type { Pool, PoolConnection } from "mysql2/promise";
import dotenv from "dotenv";
import { getConnectionConfig } from "./scripts/dbConfig";
dotenv.config();

// JawsDB's free plan caps the account at 10 concurrent connections. mysql2 defaults to a
// pool of 10, so a busy web dyno can claim every slot and starve the release-phase
// migration, which fails the deploy. Leave headroom for it and for one-off dynos.
const connectionLimit = process.env.DB_POOL_LIMIT
    ? parseInt(process.env.DB_POOL_LIMIT)
    : 5;

/** The transaction open in the current async context; `conn` is null once it has ended. */
export interface AmbientTransaction {
    conn: PoolConnection | null;
    depth: number;
}

export const ambientTransaction = new AsyncLocalStorage<AmbientTransaction>();

const basePool = mysql.createPool({ ...getConnectionConfig(), connectionLimit }).promise();

// Inside withTransaction, pool.query and pool.execute run on the open transaction's connection, so
// service functions that query the pool take part in their caller's transaction.
const pool: Pool = new Proxy(basePool, {
    get(target, prop) {
        const conn = prop === 'query' || prop === 'execute' ? ambientTransaction.getStore()?.conn : null;
        const owner = conn ?? target;
        const value = Reflect.get(owner, prop, owner);
        return typeof value === 'function' ? value.bind(owner) : value;
    },
});

export default pool;
