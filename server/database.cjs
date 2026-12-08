"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { exercises: EXERCISES } = require("../exercise-config.json");
const EXERCISE_IDS = EXERCISES.map(({ id }) => id);
const EXERCISE_CHECK_SQL = EXERCISE_IDS.map((id) => `'${id.replaceAll("'", "''")}'`).join(", ");

function openDatabase(filename) {
    if (filename === undefined && process.env.DATABASE_URL) {
        let Pool;
        try {
            ({ Pool } = require("pg"));
        } catch {
            throw new Error("PostgreSQL is configured but the pg package is missing. Run npm install.");
        }
        const pool = new Pool({
            connectionString: process.env.DATABASE_URL,
            ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: true } : undefined
        });
        return { __formfitPostgres: true, pool, close: () => pool.end() };
    }

    filename ||= path.join(__dirname, "data", "formfit.sqlite");
    if (filename !== ":memory:") {
        fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
    }

    const db = new DatabaseSync(filename);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec([
        "CREATE TABLE IF NOT EXISTS users (",
        " id TEXT PRIMARY KEY,",
        " name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),",
        " email TEXT NOT NULL COLLATE NOCASE UNIQUE,",
        " password_hash TEXT,",
        " password_salt TEXT,",
        " provider TEXT NOT NULL DEFAULT 'password' CHECK (provider IN ('password', 'google')),",
        " picture TEXT NOT NULL DEFAULT '',",
        " created_at TEXT NOT NULL,",
        " role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher'))",
        ");",
        "CREATE TABLE IF NOT EXISTS sessions (",
        " token_hash TEXT PRIMARY KEY,",
        " user_id TEXT REFERENCES users(id) ON DELETE CASCADE,",
        " guest_id TEXT,",
        " created_at TEXT NOT NULL,",
        " expires_at TEXT NOT NULL,",
        " CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
        ");",
        "CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);",
        "CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);",
        "CREATE TABLE IF NOT EXISTS workouts (",
        " id TEXT PRIMARY KEY,",
        " user_id TEXT REFERENCES users(id) ON DELETE CASCADE,",
        " guest_id TEXT,",
        " date TEXT NOT NULL,",
        " title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 60),",
        " notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 400),",
        ` exercise TEXT NOT NULL CHECK (exercise IN (${EXERCISE_CHECK_SQL})),`,
        " form_score REAL CHECK (form_score IS NULL OR form_score BETWEEN 0 AND 100),",
        " rep_count INTEGER NOT NULL DEFAULT 0 CHECK (rep_count BETWEEN 0 AND 1000),",
        " range_of_motion REAL CHECK (range_of_motion IS NULL OR range_of_motion BETWEEN 0 AND 360),",
        " tempo REAL CHECK (tempo IS NULL OR tempo BETWEEN 0 AND 3600),",
        " duration_seconds REAL CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 86400),",
        " best_hold_seconds REAL CHECK (best_hold_seconds IS NULL OR best_hold_seconds BETWEEN 0 AND 86400),",
        " details_json TEXT NOT NULL DEFAULT '{}',",
        " legacy_id TEXT,",
        " CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
        ");",
        "CREATE INDEX IF NOT EXISTS idx_workouts_user_date ON workouts(user_id, date DESC);",
        "CREATE INDEX IF NOT EXISTS idx_workouts_guest_date ON workouts(guest_id, date DESC);",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_user_legacy ON workouts(user_id, legacy_id) WHERE user_id IS NOT NULL AND legacy_id IS NOT NULL;",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_guest_legacy ON workouts(guest_id, legacy_id) WHERE guest_id IS NOT NULL AND legacy_id IS NOT NULL;",
        "CREATE TABLE IF NOT EXISTS workout_reps (",
        " workout_id TEXT NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,",
        " rep_number INTEGER NOT NULL CHECK (rep_number BETWEEN 1 AND 1000),",
        " form_score REAL CHECK (form_score IS NULL OR form_score BETWEEN 0 AND 100),",
        " range_of_motion REAL CHECK (range_of_motion IS NULL OR range_of_motion BETWEEN 0 AND 360),",
        " duration REAL CHECK (duration IS NULL OR duration BETWEEN 0 AND 3600),",
        " confidence REAL CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100),",
        " side TEXT,",
        " depth_score REAL CHECK (depth_score IS NULL OR depth_score BETWEEN 0 AND 100),",
        " hip_score REAL CHECK (hip_score IS NULL OR hip_score BETWEEN 0 AND 100),",
        " torso_score REAL CHECK (torso_score IS NULL OR torso_score BETWEEN 0 AND 100),",
        " bottom_stability_score REAL CHECK (bottom_stability_score IS NULL OR bottom_stability_score BETWEEN 0 AND 100),",
        " knee_angle REAL CHECK (knee_angle IS NULL OR knee_angle BETWEEN -360 AND 360),",
        " hip_angle REAL CHECK (hip_angle IS NULL OR hip_angle BETWEEN -360 AND 360),",
        " torso_angle REAL CHECK (torso_angle IS NULL OR torso_angle BETWEEN -360 AND 360),",
        " elbow_stability_score REAL CHECK (elbow_stability_score IS NULL OR elbow_stability_score BETWEEN 0 AND 100),",
        " rom_score REAL CHECK (rom_score IS NULL OR rom_score BETWEEN 0 AND 100),",
        " tempo_score REAL CHECK (tempo_score IS NULL OR tempo_score BETWEEN 0 AND 100),",
        " top_angle REAL CHECK (top_angle IS NULL OR top_angle BETWEEN -360 AND 360),",
        " bottom_angle REAL CHECK (bottom_angle IS NULL OR bottom_angle BETWEEN -360 AND 360),",
        " feedback_json TEXT NOT NULL DEFAULT '[]',",
        " metrics_json TEXT NOT NULL DEFAULT '{}',",
        " PRIMARY KEY (workout_id, rep_number)",
        ");",
        "CREATE TABLE IF NOT EXISTS video_assets (",
        " id TEXT PRIMARY KEY,",
        " user_id TEXT REFERENCES users(id) ON DELETE CASCADE,",
        " guest_id TEXT,",
        " workout_id TEXT REFERENCES workouts(id) ON DELETE SET NULL,",
        " storage_key TEXT NOT NULL UNIQUE,",
        " file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),",
        " content_type TEXT NOT NULL CHECK (content_type LIKE 'video/%'),",
        " size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),",
        " duration_seconds REAL CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 86400),",
        " created_at TEXT NOT NULL,",
        " CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
        ");",
        "CREATE INDEX IF NOT EXISTS idx_video_assets_user_created ON video_assets(user_id, created_at DESC);",
        "CREATE INDEX IF NOT EXISTS idx_video_assets_workout ON video_assets(workout_id);",
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
    ].join("\n"));

    const userColumns = db.prepare("PRAGMA table_info(users)").all();
    if (!userColumns.some((column) => column.name === "role")) {
        db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher'))");
    }

    migrateSqliteWorkouts(db);

    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
    return db;
}

function pgSql(sql) {
    let index = 0;
    return sql.replace(/\?/g, () => "$" + (++index));
}

function migrateSqliteWorkouts(db) {
    const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workouts'").get();
    const columns = db.prepare("PRAGMA table_info(workouts)").all().map((column) => column.name);
    const repColumns = db.prepare("PRAGMA table_info(workout_reps)").all().map((column) => column.name);
    const sql = table?.sql || "";
    const needsRebuild = !columns.includes("duration_seconds") || !columns.includes("best_hold_seconds") ||
        !columns.includes("details_json") || EXERCISE_IDS.some((id) => !sql.includes(`'${id}'`));

    if (needsRebuild) {
        const durationColumn = columns.includes("duration_seconds") ? "duration_seconds" : "NULL";
        const bestHoldColumn = columns.includes("best_hold_seconds") ? "best_hold_seconds" : "NULL";
        const detailsColumn = columns.includes("details_json") ? "details_json" : "'{}'";
        db.exec("PRAGMA foreign_keys = OFF");
        db.exec("BEGIN IMMEDIATE");
        try {
            db.exec([
                "CREATE TABLE workouts_migrating (",
                " id TEXT PRIMARY KEY,",
                " user_id TEXT REFERENCES users(id) ON DELETE CASCADE,",
                " guest_id TEXT, date TEXT NOT NULL,",
                " title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 60),",
                " notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 400),",
                ` exercise TEXT NOT NULL CHECK (exercise IN (${EXERCISE_CHECK_SQL})),`,
                " form_score REAL CHECK (form_score IS NULL OR form_score BETWEEN 0 AND 100),",
                " rep_count INTEGER NOT NULL DEFAULT 0 CHECK (rep_count BETWEEN 0 AND 1000),",
                " range_of_motion REAL CHECK (range_of_motion IS NULL OR range_of_motion BETWEEN 0 AND 360),",
                " tempo REAL CHECK (tempo IS NULL OR tempo BETWEEN 0 AND 3600),",
                " duration_seconds REAL CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 86400),",
                " best_hold_seconds REAL CHECK (best_hold_seconds IS NULL OR best_hold_seconds BETWEEN 0 AND 86400),",
                " details_json TEXT NOT NULL DEFAULT '{}',",
                " legacy_id TEXT, CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
                ");",
                `INSERT INTO workouts_migrating (id, user_id, guest_id, date, title, notes, exercise, form_score, rep_count, range_of_motion, tempo, duration_seconds, best_hold_seconds, details_json, legacy_id) SELECT id, user_id, guest_id, date, title, notes, exercise, form_score, rep_count, range_of_motion, tempo, ${durationColumn}, ${bestHoldColumn}, ${detailsColumn}, legacy_id FROM workouts;`,
                "DROP TABLE workouts;",
                "ALTER TABLE workouts_migrating RENAME TO workouts;",
                "CREATE INDEX IF NOT EXISTS idx_workouts_user_date ON workouts(user_id, date DESC);",
                "CREATE INDEX IF NOT EXISTS idx_workouts_guest_date ON workouts(guest_id, date DESC);",
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_user_legacy ON workouts(user_id, legacy_id) WHERE user_id IS NOT NULL AND legacy_id IS NOT NULL;",
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_guest_legacy ON workouts(guest_id, legacy_id) WHERE guest_id IS NOT NULL AND legacy_id IS NOT NULL;"
            ].join("\n"));
            const violations = db.prepare("PRAGMA foreign_key_check").all();
            if (violations.length) throw new Error("Workout migration found broken foreign-key references.");
            db.exec("COMMIT");
        } catch (error) {
            db.exec("ROLLBACK");
            throw error;
        } finally {
            db.exec("PRAGMA foreign_keys = ON");
        }
    }
    if (!repColumns.includes("metrics_json")) {
        db.exec("ALTER TABLE workout_reps ADD COLUMN metrics_json TEXT NOT NULL DEFAULT '{}'");
    }
    db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?) ON CONFLICT(version) DO NOTHING")
        .run(new Date().toISOString());
    db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (2, ?) ON CONFLICT(version) DO NOTHING")
        .run(new Date().toISOString());
}

function prepared(execute, sql) {
    const query = pgSql(sql);
    return {
        async get(...params) {
            const result = await execute(query, params);
            return result.rows[0];
        },
        async all(...params) {
            const result = await execute(query, params);
            return result.rows;
        },
        async run(...params) {
            const result = await execute(query, params);
            return { changes: result.rowCount };
        }
    };
}

const POSTGRES_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS users (",
    " id TEXT PRIMARY KEY,",
    " name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),",
    " email TEXT NOT NULL UNIQUE,",
    " password_hash TEXT, password_salt TEXT,",
    " provider TEXT NOT NULL DEFAULT 'password' CHECK (provider IN ('password', 'google')),",
    " picture TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,",
    " role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher'))",
    ");",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher'));",
    "CREATE TABLE IF NOT EXISTS sessions (",
    " token_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,",
    " guest_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,",
    " CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);",
    "CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);",
    "CREATE TABLE IF NOT EXISTS workouts (",
    " id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, guest_id TEXT,",
    " date TEXT NOT NULL, title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 60),",
    " notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 400),",
    ` exercise TEXT NOT NULL CHECK (exercise IN (${EXERCISE_CHECK_SQL})),`,
    " form_score DOUBLE PRECISION CHECK (form_score IS NULL OR form_score BETWEEN 0 AND 100),",
    " rep_count INTEGER NOT NULL DEFAULT 0 CHECK (rep_count BETWEEN 0 AND 1000),",
    " range_of_motion DOUBLE PRECISION CHECK (range_of_motion IS NULL OR range_of_motion BETWEEN 0 AND 360),",
    " tempo DOUBLE PRECISION CHECK (tempo IS NULL OR tempo BETWEEN 0 AND 3600),",
    " duration_seconds DOUBLE PRECISION CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 86400), legacy_id TEXT,",
    " best_hold_seconds DOUBLE PRECISION CHECK (best_hold_seconds IS NULL OR best_hold_seconds BETWEEN 0 AND 86400),",
    " details_json TEXT NOT NULL DEFAULT '{}',",
    " CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_workouts_user_date ON workouts(user_id, date DESC);",
    "CREATE INDEX IF NOT EXISTS idx_workouts_guest_date ON workouts(guest_id, date DESC);",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_user_legacy ON workouts(user_id, legacy_id) WHERE user_id IS NOT NULL AND legacy_id IS NOT NULL;",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_guest_legacy ON workouts(guest_id, legacy_id) WHERE guest_id IS NOT NULL AND legacy_id IS NOT NULL;",
    "CREATE TABLE IF NOT EXISTS workout_reps (",
    " workout_id TEXT NOT NULL REFERENCES workouts(id) ON DELETE CASCADE, rep_number INTEGER NOT NULL CHECK (rep_number BETWEEN 1 AND 1000),",
    " form_score DOUBLE PRECISION CHECK (form_score IS NULL OR form_score BETWEEN 0 AND 100),",
    " range_of_motion DOUBLE PRECISION CHECK (range_of_motion IS NULL OR range_of_motion BETWEEN 0 AND 360),",
    " duration DOUBLE PRECISION CHECK (duration IS NULL OR duration BETWEEN 0 AND 3600),",
    " confidence DOUBLE PRECISION CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100), side TEXT,",
    " depth_score DOUBLE PRECISION CHECK (depth_score IS NULL OR depth_score BETWEEN 0 AND 100),",
    " hip_score DOUBLE PRECISION CHECK (hip_score IS NULL OR hip_score BETWEEN 0 AND 100),",
    " torso_score DOUBLE PRECISION CHECK (torso_score IS NULL OR torso_score BETWEEN 0 AND 100),",
    " bottom_stability_score DOUBLE PRECISION CHECK (bottom_stability_score IS NULL OR bottom_stability_score BETWEEN 0 AND 100),",
    " knee_angle DOUBLE PRECISION CHECK (knee_angle IS NULL OR knee_angle BETWEEN -360 AND 360),",
    " hip_angle DOUBLE PRECISION CHECK (hip_angle IS NULL OR hip_angle BETWEEN -360 AND 360),",
    " torso_angle DOUBLE PRECISION CHECK (torso_angle IS NULL OR torso_angle BETWEEN -360 AND 360),",
    " elbow_stability_score DOUBLE PRECISION CHECK (elbow_stability_score IS NULL OR elbow_stability_score BETWEEN 0 AND 100),",
    " rom_score DOUBLE PRECISION CHECK (rom_score IS NULL OR rom_score BETWEEN 0 AND 100),",
    " tempo_score DOUBLE PRECISION CHECK (tempo_score IS NULL OR tempo_score BETWEEN 0 AND 100),",
    " top_angle DOUBLE PRECISION CHECK (top_angle IS NULL OR top_angle BETWEEN -360 AND 360),",
    " bottom_angle DOUBLE PRECISION CHECK (bottom_angle IS NULL OR bottom_angle BETWEEN -360 AND 360),",
    " feedback_json TEXT NOT NULL DEFAULT '[]', metrics_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (workout_id, rep_number)",
    ");",
    "CREATE TABLE IF NOT EXISTS video_assets (",
    " id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, guest_id TEXT,",
    " workout_id TEXT REFERENCES workouts(id) ON DELETE SET NULL, storage_key TEXT NOT NULL UNIQUE,",
    " file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),",
    " content_type TEXT NOT NULL CHECK (content_type LIKE 'video/%'),",
    " size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),",
    " duration_seconds DOUBLE PRECISION CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 86400),",
    " created_at TEXT NOT NULL, CHECK ((user_id IS NULL) <> (guest_id IS NULL))",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_video_assets_user_created ON video_assets(user_id, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_video_assets_workout ON video_assets(workout_id);",
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)"
].join("\n");

async function migratePostgresWorkouts(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 1");
        if (applied.rowCount === 0) {
            await connection.query("ALTER TABLE workouts ADD COLUMN IF NOT EXISTS duration_seconds DOUBLE PRECISION CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 0 AND 86400)");
            await connection.query("ALTER TABLE workouts ADD COLUMN IF NOT EXISTS best_hold_seconds DOUBLE PRECISION CHECK (best_hold_seconds IS NULL OR best_hold_seconds BETWEEN 0 AND 86400)");
            await connection.query("ALTER TABLE workouts DROP CONSTRAINT IF EXISTS workouts_exercise_check");
            await connection.query(`ALTER TABLE workouts ADD CONSTRAINT workouts_exercise_check CHECK (exercise IN (${EXERCISE_CHECK_SQL}))`);
            await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (1, NOW()) ON CONFLICT(version) DO NOTHING");
        }
        const detailsMigration = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 2");
        if (detailsMigration.rowCount === 0) {
            await connection.query("ALTER TABLE workouts ADD COLUMN IF NOT EXISTS details_json TEXT NOT NULL DEFAULT '{}'");
            await connection.query("ALTER TABLE workout_reps ADD COLUMN IF NOT EXISTS metrics_json TEXT NOT NULL DEFAULT '{}'");
            await connection.query("ALTER TABLE workouts DROP CONSTRAINT IF EXISTS workouts_exercise_check");
            await connection.query(`ALTER TABLE workouts ADD CONSTRAINT workouts_exercise_check CHECK (exercise IN (${EXERCISE_CHECK_SQL}))`);
            await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (2, NOW()) ON CONFLICT(version) DO NOTHING");
        }
        await connection.query("COMMIT");
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally {
        connection.release();
    }
}

function createDatabaseStore(database) {
    if (database?.__formfitPostgres) {
        const pool = database.pool;
        const fromClient = (client) => ({
            prepare(sql) {
                return prepared((query, params) => client.query(query, params), sql);
            },
            async transaction(callback) {
                const connection = await pool.connect();
                try {
                    await connection.query("BEGIN");
                    const result = await callback(fromClient(connection));
                    await connection.query("COMMIT");
                    return result;
                } catch (error) {
                    await connection.query("ROLLBACK");
                    throw error;
                } finally {
                    connection.release();
                }
            },
            ready: Promise.resolve()
        });
        const store = fromClient(pool);
        store.ready = pool.query(POSTGRES_SCHEMA)
            .then(() => migratePostgresWorkouts(pool))
            .then(() => pool.query("DELETE FROM sessions WHERE expires_at <= $1", [new Date().toISOString()]));
        return store;
    }

    return {
        ready: Promise.resolve(),
        prepare(sql) {
            const statement = database.prepare(sql);
            return {
                async get(...params) { return statement.get(...params); },
                async all(...params) { return statement.all(...params); },
                async run(...params) { return statement.run(...params); }
            };
        },
        async transaction(callback) {
            database.exec("BEGIN IMMEDIATE");
            try {
                const result = await callback(this);
                database.exec("COMMIT");
                return result;
            } catch (error) {
                database.exec("ROLLBACK");
                throw error;
            }
        },
        async close() { database.close(); }
    };
}

module.exports = { openDatabase, createDatabaseStore };
