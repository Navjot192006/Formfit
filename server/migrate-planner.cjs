"use strict";

const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const {
    migrateDiet,
    migrateDietPostgres,
    migratePlanner,
    migratePlannerPostgres,
    migrateGenerationRateLimit,
    migrateGenerationRateLimitPostgres,
    migrateWorkoutIdempotency,
    migrateWorkoutIdempotencyPostgres,
    migrateProfileAgeCompatibility,
    migrateProfileAgeCompatibilityPostgres,
    migratePlannerOwnershipCompatibility,
    migratePlannerOwnershipCompatibilityPostgres
} = require("./database.cjs");

function parseArgs(argv) {
    const targetArgs = argv.filter((arg) => arg.startsWith("--target="));
    const dbPathArgs = argv.filter((arg) => arg.startsWith("--db-path="));
    const migrationArgs = argv.filter((arg) => arg.startsWith("--migration="));
    const confirmPostgres = argv.includes("--confirm-postgres");
    const unknown = argv.filter((arg) => arg !== "--confirm-postgres" && !arg.startsWith("--target=") &&
        !arg.startsWith("--db-path=") && !arg.startsWith("--migration="));
    if (unknown.length) throw new Error(`Unknown argument: ${unknown[0]}`);
    if (targetArgs.length !== 1) throw new Error("Specify exactly one target: --target=sqlite or --target=postgres.");
    if (dbPathArgs.length > 1) throw new Error("Specify --db-path only once.");
    if (migrationArgs.length > 1) throw new Error("Specify --migration only once.");
    const target = targetArgs[0].slice("--target=".length);
    const migration = migrationArgs.length ? migrationArgs[0].slice("--migration=".length) : "planner";
    if (!["sqlite", "postgres"].includes(target)) throw new Error("Invalid target. Choose sqlite or postgres.");
    if (!["planner", "diet", "rate-limit", "workout-idempotency", "profile-age-compatibility", "planner-ownership-compatibility"].includes(migration)) {
        throw new Error("Invalid migration. Choose planner, diet, rate-limit, workout-idempotency, profile-age-compatibility, or planner-ownership-compatibility.");
    }
    const dbPath = dbPathArgs.length ? dbPathArgs[0].slice("--db-path=".length) : undefined;
    if (dbPathArgs.length && !dbPath.trim()) throw new Error("--db-path requires a non-empty path.");
    if (dbPathArgs.length && target !== "sqlite") throw new Error("--db-path can only be used with --target=sqlite.");
    if (target === "postgres" && !confirmPostgres) throw new Error("PostgreSQL requires the additional --confirm-postgres flag.");
    if (target === "sqlite" && confirmPostgres) throw new Error("Do not use --confirm-postgres with the SQLite target.");
    return { target, ...(dbPathArgs.length ? { dbPath } : {}), ...(migrationArgs.length ? { migration } : {}) };
}

function safePostgresHost(connectionString) {
    try { return new URL(connectionString).hostname || "unknown host"; }
    catch { throw new Error("DATABASE_URL is not a valid PostgreSQL connection URL."); }
}

async function runPlannerMigration({ target, migration = "planner", confirmPostgres = false, databaseUrl = "", pgSsl = false, sqlitePath }, deps = {}) {
    if (!["sqlite", "postgres"].includes(target)) throw new Error("Specify target sqlite or postgres.");
    if (!["planner", "diet", "rate-limit", "workout-idempotency", "profile-age-compatibility", "planner-ownership-compatibility"].includes(migration)) {
        throw new Error("Specify migration planner, diet, rate-limit, workout-idempotency, profile-age-compatibility, or planner-ownership-compatibility.");
    }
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
        const migrate = migration === "diet"
            ? (deps.migrateDietPostgres || migrateDietPostgres)
            : migration === "rate-limit"
                ? (deps.migrateGenerationRateLimitPostgres || migrateGenerationRateLimitPostgres)
                : migration === "workout-idempotency"
                    ? (deps.migrateWorkoutIdempotencyPostgres || migrateWorkoutIdempotencyPostgres)
                    : migration === "profile-age-compatibility"
                        ? (deps.migrateProfileAgeCompatibilityPostgres || migrateProfileAgeCompatibilityPostgres)
                    : migration === "planner-ownership-compatibility"
                        ? (deps.migratePlannerOwnershipCompatibilityPostgres || migratePlannerOwnershipCompatibilityPostgres)
                : (deps.migratePostgres || migratePlannerPostgres);
        try { return await migrate(pool); }
        finally { await pool.end(); }
    }

    const db = (deps.openSqlite || ((filename) => new DatabaseSync(filename)))(
        sqlitePath || path.join(__dirname, "data", "formfit.sqlite")
    );
    try {
        db.exec("PRAGMA foreign_keys = ON");
        const migrate = migration === "diet"
            ? (deps.migrateDiet || migrateDiet)
            : migration === "rate-limit"
                ? (deps.migrateGenerationRateLimit || migrateGenerationRateLimit)
                : migration === "workout-idempotency"
                    ? (deps.migrateWorkoutIdempotency || migrateWorkoutIdempotency)
                    : migration === "profile-age-compatibility"
                        ? (deps.migrateProfileAgeCompatibility || migrateProfileAgeCompatibility)
                    : migration === "planner-ownership-compatibility"
                        ? (deps.migratePlannerOwnershipCompatibility || migratePlannerOwnershipCompatibility)
                : (deps.migrateSqlite || migratePlanner);
        return migrate(db);
    } finally { db.close(); }
}

async function main(argv = process.argv.slice(2), env = process.env, deps = {}) {
    const { target, dbPath, migration = "planner" } = parseArgs(argv);
    const applied = await runPlannerMigration({
        target,
        migration,
        sqlitePath: dbPath,
        confirmPostgres: argv.includes("--confirm-postgres"),
        databaseUrl: env.DATABASE_URL || "",
        pgSsl: env.PGSSL === "true"
    }, deps);
    const migrationName = migration === "diet"
        ? "Diet plan migration 4"
        : migration === "rate-limit" ? "AI generation rate limit migration 5"
            : migration === "workout-idempotency" ? "Workout idempotency migration 6"
                : migration === "profile-age-compatibility" ? "Profile age compatibility migration 7"
                    : migration === "planner-ownership-compatibility" ? "Planner ownership compatibility migration 8" : "Exercise Planner migration 3";
    (deps.log || console.log)(applied ? `${migrationName} applied.` : `${migrationName} is already applied.`);
}

if (require.main === module) {
    main().catch((error) => {
        console.error("Exercise Planner migration failed:", error.message);
        process.exitCode = 1;
    });
}

module.exports = { parseArgs, safePostgresHost, runPlannerMigration, main };
