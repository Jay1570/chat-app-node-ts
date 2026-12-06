import { drizzle } from "drizzle-orm/node-postgres";
import env from "@/config/env.js";
import { logger } from "@/core/logger.js";
import { sql } from "drizzle-orm";
import { Pool } from "pg";

const pool = new Pool({
    connectionString: env.DB_URL,

    // Connection pool configuration
    max: 10,
    min: 2,

    // Timeouts
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 30_000,
    query_timeout: 30_000,

    // Keep connections alive
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
});

pool.on("error", (error) => {
    logger.error("Unexpected PostgreSQL pool error", { error });
});

const db = drizzle({
    client: pool,
    logger: {
        logQuery(query, params) {
            logger.debug("db query", {
                query,
                paramCount: params.length,
                params: env.NODE_ENV === "development" ? params : undefined,
            });
        },
    },
    jit: true,
});

export type DB = Omit<typeof db, "$client">;

await db.execute(sql`SELECT 1 + 1 AS result`);

export default db;
