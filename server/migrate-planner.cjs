"use strict";

const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { migratePlanner, migratePlannerPostgres } = require("./database.cjs");

function parseArgs(argv) {
    const targetArgs = argv.filter((arg) => arg.startsWith("--target="));
    const dbPathArgs = argv.filter((arg) => arg.startsWith("--db-path="));
    const confirmPostgres = argv.includes("--confirm-postgres");
    const unknown = argv.filter((arg) => arg !== "--confirm-postgres" && !arg.startsWith("--target=") && !arg.startsWith("--db-path="));
    if (unknown.length) throw new Error(`Unknown argument: ${unknown[0]}`);
    if (targetArgs.length !== 1) throw new Error("Specify exactly one target: --target=sqlite or --target=postgres.");
    if (dbPathArgs.length > 1) throw new Error("Specify --db-path only once.");
    const target = targetArgs[0].slice("--target=".length);
    if (!["sqlite", "postgres"].includes(target)) throw new Error("Invalid target. Choose sqlite or postgres.");
    const dbPath = dbPathArgs.length ? dbPathArgs[0].slice("--db-path=".length) : undefined;
    if (dbPathArgs.length && !dbPath.trim()) throw new Error("--db-path requires a non-empty path.");
    if (dbPathArgs.length && target !== "sqlite") throw new Error("--db-path can only be used with --target=sqlite.");
    if (target === "postgres" && !confirmPostgres) throw new Error("PostgreSQL requires the additional --confirm-postgres flag.");
    if (target === "sqlite" && confirmPostgres) throw new Error("Do not use --confirm-postgres with the SQLite target.");
    return { target, ...(dbPathArgs.length ? { dbPath } : {}) };
}

function safePostgresHost(connectionString) {
    try { return new URL(connectionString).hostname || "unknown host"; }
    catch { throw new Error("DATABASE_URL is not a valid PostgreSQL connection URL."); }
}

async function runPlannerMigration({ target, confirmPostgres = false, databaseUrl = "", pgSsl = false, sqlitePath }, deps = {}) {
    if (!["sqlite", "postgres"].includes(target)) throw new Error("Specify target sqlite or postgres.");
    if (target === "postgres" && !confirmPostgres) throw new Error("PostgreSQL requires the additional --confirm-postgres flag.");
    if (target === "sqlite" && confirmPostgres) throw new Error("Do not use --confirm-postgres with the SQLite target.");

    if (target === "postgres") {
        if (!databaseUrl) throw new Error("PostgreSQL target selected, but DATABASE_URL is not configured.");
        const host = safePostgresHost(databaseUrl);
        (deps.log || console.log)(`PostgreSQL migration target host: ${host}`);
        const pool = (deps.createPool || ((options) => {
            const { Pool } = require("pg");
            return new Pool(options);
        }))({ connectionString: databaseUrl, ssl: pgSsl ? { rejectUnauthorized: true } : undefined });
        try { return await (deps.migratePostgres || migratePlannerPostgres)(pool); }
        finally { await pool.end(); }
    }

    const db = (deps.openSqlite || ((filename) => new DatabaseSync(filename)))(
        sqlitePath || path.join(__dirname, "data", "formfit.sqlite")
    );
    try {
        db.exec("PRAGMA foreign_keys = ON");
        return (deps.migrateSqlite || migratePlanner)(db);
    } finally { db.close(); }
}

async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
    const { target, dbPath } = parseArgs(argv);
    const applied = await runPlannerMigration({
        target,
        sqlitePath: dbPath,
        confirmPostgres: argv.includes("--confirm-postgres"),
        databaseUrl: env.DATABASE_URL || "",
        pgSsl: env.PGSSL === "true"
    }, deps);
    (deps.log || console.log)(applied ? "Exercise Planner migration 3 applied." : "Exercise Planner migration 3 is already applied.");
}

if (require.main === module) {
    main().catch((error) => {
        console.error("Exercise Planner migration failed:", error.message);
        process.exitCode = 1;
    });
}

module.exports = { parseArgs, safePostgresHost, runPlannerMigration, main };
