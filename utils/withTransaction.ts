import { PoolConnection } from 'mysql2/promise';
import pool, { ambientTransaction, AmbientTransaction } from '../database';

/** Runs a nested callback on the open transaction behind a savepoint, so a caught failure undoes only its own writes. */
async function runNested<T>(tx: AmbientTransaction, conn: PoolConnection, callback: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const savepoint = `sp_${++tx.depth}`;
    await conn.query(`SAVEPOINT ${savepoint}`);
    try {
        const result = await callback(conn);
        await conn.query(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
    } catch (error) {
        // MySQL drops every savepoint when it rolls back a deadlocked transaction; the original error matters more.
        await conn.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => {});
        throw error;
    }
}

/**
 * Runs a callback inside a MySQL transaction: commits on success, rolls back on any throw.
 * Called inside another withTransaction it joins that transaction, which then decides the commit.
 * Nested calls must be awaited one at a time, since they share one connection.
 * @param callback Function that receives the connection and performs queries on it.
 * @returns The resolved value of the callback.
 */
async function withTransaction<T>(callback: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const open = ambientTransaction.getStore();
    if (open?.conn) return runNested(open, open.conn, callback);

    const conn = await pool.getConnection();
    const tx: AmbientTransaction = { conn, depth: 0 };
    try {
        await conn.beginTransaction();
        const result = await ambientTransaction.run(tx, () => callback(conn));
        await conn.commit();
        return result;
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        // Work still running in this async context after the end goes back to the pool.
        tx.conn = null;
        conn.release();
    }
}

export default withTransaction;
