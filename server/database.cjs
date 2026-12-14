"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { exercises: EXERCISES } = require("../exercise-config.json");
const EXERCISE_IDS = EXERCISES.map(({ id }) => id);
const EXERCISE_CHECK_SQL = EXERCISE_IDS.map((id) => `'${id.replaceAll("'", "''")}'`).join(", ");
const LIBRARY_EXERCISE_IDS = require("../exercise-library.json").exercises.map(({ id }) => id);
const LIBRARY_EXERCISE_CHECK_SQL = LIBRARY_EXERCISE_IDS.map((id) => `'${id.replaceAll("'", "''")}'`).join(", ");
const FITNESS_GOAL_SQL = "'muscle-gain', 'fat-loss', 'general-fitness', 'strength', 'endurance', 'flexibility'";
const EXPERIENCE_SQL = "'beginner', 'intermediate', 'advanced'";
const PLANNER_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS user_fitness_profiles (",
    " user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,",
    ` fitness_goal TEXT NOT NULL CHECK (fitness_goal IN (${FITNESS_GOAL_SQL})),`,
    ` experience_level TEXT NOT NULL CHECK (experience_level IN (${EXPERIENCE_SQL})),`,
    " equipment TEXT NOT NULL DEFAULT '[]',",
    " equipment_custom TEXT NOT NULL DEFAULT '' CHECK (length(equipment_custom) <= 80),",
    " workout_days INTEGER NOT NULL CHECK (workout_days BETWEEN 2 AND 6),",
    " duration_minutes INTEGER NOT NULL CHECK (duration_minutes IN (15, 30, 45, 60, 90)),",
    " preferred_exercise_ids TEXT NOT NULL DEFAULT '[]',",
    " avoided_exercise_ids TEXT NOT NULL DEFAULT '[]',",
    " setting TEXT NOT NULL DEFAULT '' CHECK (setting IN ('', 'home', 'gym')),",
    " created_at TEXT NOT NULL,",
    " updated_at TEXT NOT NULL",
    ");",
    "CREATE TABLE IF NOT EXISTS exercise_plans (",
    " id TEXT PRIMARY KEY,",
    " user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    " name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),",
    ` fitness_goal TEXT CHECK (fitness_goal IS NULL OR fitness_goal IN (${FITNESS_GOAL_SQL})),`,
    ` experience_level TEXT CHECK (experience_level IS NULL OR experience_level IN (${EXPERIENCE_SQL})),`,
    " creation_method TEXT NOT NULL CHECK (creation_method IN ('ai', 'manual')),",
    " start_date TEXT NOT NULL,",
    " end_date TEXT NOT NULL,",
    " status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),",
    " notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 400),",
    " created_at TEXT NOT NULL,",
    " updated_at TEXT NOT NULL,",
    " UNIQUE (id, user_id)",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_exercise_plans_user_status ON exercise_plans(user_id, status, start_date DESC);",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_exercise_plans_one_active ON exercise_plans(user_id) WHERE status = 'active';",
    "CREATE TABLE IF NOT EXISTS planned_workout_days (",
    " id TEXT PRIMARY KEY,",
    " plan_id TEXT NOT NULL,",
    " user_id TEXT NOT NULL,",
    " day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),",
    " is_rest_day INTEGER NOT NULL DEFAULT 0 CHECK (is_rest_day IN (0, 1)),",
    " title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 40),",
    " sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 6),",
    " UNIQUE (plan_id, day_of_week),",
    " UNIQUE (id, plan_id, user_id),",
    " FOREIGN KEY (plan_id, user_id) REFERENCES exercise_plans(id, user_id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_planned_workout_days_plan ON planned_workout_days(plan_id);",
    "CREATE TABLE IF NOT EXISTS planned_exercises (",
    " id TEXT PRIMARY KEY,",
    " day_id TEXT NOT NULL, plan_id TEXT NOT NULL, user_id TEXT NOT NULL,",
    ` exercise_id TEXT NOT NULL CHECK (exercise_id IN (${LIBRARY_EXERCISE_CHECK_SQL})),`,
    " sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100),",
    " sets INTEGER NOT NULL CHECK (sets BETWEEN 1 AND 20),",
    " reps INTEGER CHECK (reps IS NULL OR reps BETWEEN 1 AND 100),",
    " duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 1 AND 7200),",
    " rest_seconds INTEGER NOT NULL DEFAULT 60 CHECK (rest_seconds BETWEEN 0 AND 600),",
    " notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 200),",
    " CHECK (reps IS NOT NULL OR duration_seconds IS NOT NULL),",
    " UNIQUE (id, plan_id, user_id),",
    " UNIQUE (id, plan_id, user_id, exercise_id),",
    " FOREIGN KEY (day_id, plan_id, user_id) REFERENCES planned_workout_days(id, plan_id, user_id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_planned_exercises_day ON planned_exercises(day_id, sort_order);",
    "CREATE TABLE IF NOT EXISTS exercise_completions (",
    " id TEXT PRIMARY KEY,",
    " user_id TEXT NOT NULL, plan_id TEXT NOT NULL, planned_exercise_id TEXT NOT NULL,",
    " exercise_id TEXT NOT NULL CHECK (length(exercise_id) BETWEEN 1 AND 80),",
    " workout_id TEXT REFERENCES workouts(id) ON DELETE SET NULL,",
    " source TEXT NOT NULL CHECK (source IN ('analyzer', 'manual')),",
    " completed_at TEXT NOT NULL,",
    " UNIQUE (planned_exercise_id),",
    " FOREIGN KEY (plan_id, user_id) REFERENCES exercise_plans(id, user_id) ON DELETE CASCADE,",
    " FOREIGN KEY (planned_exercise_id, plan_id, user_id, exercise_id) REFERENCES planned_exercises(id, plan_id, user_id, exercise_id) ON DELETE RESTRICT",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_exercise_completions_user ON exercise_completions(user_id, completed_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_exercise_completions_workout ON exercise_completions(workout_id);"
].join("\n");

const DIET_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS diet_plans (",
    " id TEXT PRIMARY KEY,",
    " user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    " content_hash TEXT NOT NULL CHECK (length(content_hash) = 64),",
    " plan_json TEXT NOT NULL CHECK (length(plan_json) BETWEEN 1 AND 60000),",
    " created_at TEXT NOT NULL,",
    " UNIQUE (user_id, content_hash)",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_diet_plans_user_created ON diet_plans(user_id, created_at DESC);"
].join("\n");

const GENERATION_RATE_LIMIT_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS ai_generation_attempts (",
    " id TEXT PRIMARY KEY,",
    " user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    " attempted_at TEXT NOT NULL",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_ai_generation_attempts_user_time ON ai_generation_attempts(user_id, attempted_at);"
].join("\n");

const POSTGRES_GENERATION_RATE_LIMIT_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS ai_generation_attempts (",
    " id TEXT PRIMARY KEY,",
    " user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    " attempted_at TIMESTAMPTZ NOT NULL",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_ai_generation_attempts_user_time ON ai_generation_attempts(user_id, attempted_at);"
].join("\n");

const WORKOUT_IDEMPOTENCY_SCHEMA = [
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_id_user ON workouts(id, user_id);",
    "CREATE TABLE IF NOT EXISTS workout_idempotency_keys (",
    " user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,",
    " idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),",
    " payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),",
    " workout_id TEXT NOT NULL UNIQUE,",
    " created_at TEXT NOT NULL,",
    " PRIMARY KEY (user_id, idempotency_key),",
    " FOREIGN KEY (workout_id, user_id) REFERENCES workouts(id, user_id) ON DELETE CASCADE",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_workout_idempotency_created ON workout_idempotency_keys(created_at);"
].join("\n");

const POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA = WORKOUT_IDEMPOTENCY_SCHEMA.replace("created_at TEXT NOT NULL", "created_at TIMESTAMPTZ NOT NULL");

const GENERATION_ATTEMPT_LIMIT = 5;
const GENERATION_ATTEMPT_WINDOW_MS = 60 * 60 * 1000;

function rateLimitResult(attempts, nowMs) {
    if (attempts.length < GENERATION_ATTEMPT_LIMIT) {
        return { allowed: true, remaining: GENERATION_ATTEMPT_LIMIT - attempts.length - 1 };
    }
    const oldestAttemptMs = Date.parse(attempts[0].attempted_at);
    const retryAfterSeconds = Math.max(1, Math.ceil((oldestAttemptMs + GENERATION_ATTEMPT_WINDOW_MS - nowMs) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
}

function consumeSqliteGenerationAttempt(database, userId, nowMs) {
    const now = new Date(nowMs).toISOString();
    const cutoff = new Date(nowMs - GENERATION_ATTEMPT_WINDOW_MS).toISOString();
    database.exec("BEGIN IMMEDIATE");
    try {
        database.prepare("DELETE FROM ai_generation_attempts WHERE user_id = ? AND attempted_at <= ?").run(userId, cutoff);
        const attempts = database.prepare(`SELECT attempted_at FROM ai_generation_attempts
            WHERE user_id = ? AND attempted_at > ? ORDER BY attempted_at ASC`).all(userId, cutoff);
        const result = rateLimitResult(attempts, nowMs);
        if (result.allowed) {
            database.prepare("INSERT INTO ai_generation_attempts (id, user_id, attempted_at) VALUES (?, ?, ?)")
                .run(crypto.randomUUID(), userId, now);
        }
        database.exec("COMMIT");
        return result;
    } catch (error) {
        database.exec("ROLLBACK");
        throw error;
    }
}

async function consumePostgresGenerationAttempt(pool, userId) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        // Lock the owner row to serialize generation attempts across app instances.
        await connection.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
        const clock = await connection.query("SELECT clock_timestamp() AS db_now");
        const dbNow = clock.rows[0].db_now;
        await connection.query(`DELETE FROM ai_generation_attempts
            WHERE user_id = $1 AND attempted_at <= $2::timestamptz - INTERVAL '60 minutes'`, [userId, dbNow]);
        const selected = await connection.query(`SELECT attempted_at,
            CEIL(EXTRACT(EPOCH FROM (
                MIN(attempted_at) OVER () + INTERVAL '60 minutes' - $2::timestamptz
            )))::INTEGER AS retry_after_seconds
            FROM ai_generation_attempts
            WHERE user_id = $1 AND attempted_at > $2::timestamptz - INTERVAL '60 minutes'
            ORDER BY attempted_at ASC`, [userId, dbNow]);
        const result = rateLimitResult(selected.rows, Date.parse(dbNow));
        if (!result.allowed) {
            result.retryAfterSeconds = Math.max(1, Number(selected.rows[0].retry_after_seconds));
        }
        if (result.allowed) {
            await connection.query("INSERT INTO ai_generation_attempts (id, user_id, attempted_at) VALUES ($1, $2, $3::timestamptz)",
                [crypto.randomUUID(), userId, dbNow]);
        }
        await connection.query("COMMIT");
        return result;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally {
        connection.release();
    }
}

function migrateGenerationRateLimit(database) {
    if (database?.__formfitPostgres) return migrateGenerationRateLimitPostgres(database.pool);
    database.exec("BEGIN IMMEDIATE");
    try {
        if (!database.prepare("SELECT 1 FROM schema_migrations WHERE version = 4").get()) {
            throw new Error("Diet migration version 4 must be applied before generation rate limit migration version 5.");
        }
        if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = 5").get()) {
            database.exec("COMMIT");
            return false;
        }
        database.exec(GENERATION_RATE_LIMIT_SCHEMA);
        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (5, ?)").run(new Date().toISOString());
        database.exec("COMMIT");
        return true;
    } catch (error) {
        database.exec("ROLLBACK");
        throw error;
    }
}

async function migrateGenerationRateLimitPostgres(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const dietVersion = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 4");
        if (!dietVersion.rowCount) {
            throw new Error("Diet migration version 4 must be applied before generation rate limit migration version 5.");
        }
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 5");
        if (applied.rowCount) {
            await connection.query("COMMIT");
            return false;
        }
        await connection.query(POSTGRES_GENERATION_RATE_LIMIT_SCHEMA);
        await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (5, NOW())");
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally {
        connection.release();
    }
}

function migrateWorkoutIdempotency(database) {
    if (database?.__formfitPostgres) return migrateWorkoutIdempotencyPostgres(database.pool);
    database.exec("BEGIN IMMEDIATE");
    try {
        if (!database.prepare("SELECT 1 FROM schema_migrations WHERE version = 5").get()) throw new Error("Migration version 5 must be applied before version 6.");
        if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = 6").get()) { database.exec("COMMIT"); return false; }
        database.exec(WORKOUT_IDEMPOTENCY_SCHEMA);
        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (6, ?)").run(new Date().toISOString());
        database.exec("COMMIT");
        return true;
    } catch (error) { database.exec("ROLLBACK"); throw error; }
}

async function migrateWorkoutIdempotencyPostgres(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const dependency = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 5");
        if (!dependency.rowCount) throw new Error("Migration version 5 must be applied before version 6.");
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 6");
        if (applied.rowCount) { await connection.query("COMMIT"); return false; }
        await connection.query(POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA);
        await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (6, NOW())");
        await connection.query("COMMIT");
        return true;
    } catch (error) { await connection.query("ROLLBACK"); throw error; }
    finally { connection.release(); }
}

function quoteSqlIdentifier(identifier) {
    return `"${String(identifier).replaceAll('"', '""')}"`;
}

function findSqlTableClosingParen(sql, openIndex) {
    let depth = 0;
    let quote = null;
    for (let index = openIndex; index < sql.length; index += 1) {
        const char = sql[index];
        if (quote) {
            if (char === quote) {
                if (sql[index + 1] === quote && quote !== "]") index += 1;
                else quote = null;
            }
            continue;
        }
        if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
        if (char === "[") { quote = "]"; continue; }
        if (char === "(") depth += 1;
        else if (char === ")") {
            depth -= 1;
            if (depth === 0) return index;
        }
    }
    return -1;
}

function splitSqlTableDefinitions(body) {
    const definitions = [];
    let start = 0;
    let depth = 0;
    let quote = null;
    for (let index = 0; index < body.length; index += 1) {
        const char = body[index];
        if (quote) {
            if (char === quote) {
                if (body[index + 1] === quote && quote !== "]") index += 1;
                else quote = null;
            }
            continue;
        }
        if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
        if (char === "[") { quote = "]"; continue; }
        if (char === "(") depth += 1;
        else if (char === ")") depth -= 1;
        else if (char === "," && depth === 0) {
            definitions.push(body.slice(start, index));
            start = index + 1;
        }
    }
    definitions.push(body.slice(start));
    return definitions;
}

function sqlDefinitionName(definition) {
    const match = /^\s*(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))/.exec(definition);
    return match ? (match.slice(1).find((value) => value !== undefined) || "").replaceAll('""', '"').toLowerCase() : "";
}

function removeSqlNotNullConstraint(definition) {
    let quote = null;
    for (let index = 0; index < definition.length; index += 1) {
        const char = definition[index];
        if (quote) {
            if (char === quote) {
                if (definition[index + 1] === quote && quote !== "]") index += 1;
                else quote = null;
            }
            continue;
        }
        if (char === "'" || char === '"' || char === "`") { quote = char; continue; }
        if (char === "[") { quote = "]"; continue; }
        if ((index === 0 || !/[A-Za-z0-9_$]/.test(definition[index - 1])) &&
            /^NOT\s+NULL\b/i.test(definition.slice(index))) {
            const match = /^NOT\s+NULL\b/i.exec(definition.slice(index));
            return definition.slice(0, index) + definition.slice(index + match[0].length);
        }
    }
    return null;
}

function makeNullableAgeSqliteTable(createSql, temporaryName) {
    const openIndex = createSql.indexOf("(");
    const closeIndex = findSqlTableClosingParen(createSql, openIndex);
    if (openIndex < 0 || closeIndex < 0) throw new Error("Could not safely inspect the fitness profile table definition.");

    const definitions = splitSqlTableDefinitions(createSql.slice(openIndex + 1, closeIndex));
    const ageIndex = definitions.findIndex((definition) => sqlDefinitionName(definition) === "age");
    if (ageIndex < 0) throw new Error("The fitness profile age column was reported by SQLite but is missing from its table definition.");
    const nullableAgeDefinition = removeSqlNotNullConstraint(definitions[ageIndex]);
    if (nullableAgeDefinition === null) throw new Error("Could not safely remove the legacy age NOT NULL constraint.");
    definitions[ageIndex] = nullableAgeDefinition;

    const createHeader = createSql.slice(0, openIndex).trimEnd();
    const tableHeader = /^(CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?:(?:"main"|main)\.)?(?:"user_fitness_profiles"|`user_fitness_profiles`|\[user_fitness_profiles\]|user_fitness_profiles)$/i;
    if (!tableHeader.test(createHeader)) throw new Error("Could not safely identify the fitness profile table definition.");
    const replacementHeader = createHeader.replace(tableHeader, `$1${quoteSqlIdentifier(temporaryName)}`);
    return replacementHeader + " (" + definitions.join(",") + createSql.slice(closeIndex);
}

function migrateProfileAgeCompatibility(database) {
    if (database?.__formfitPostgres) return migrateProfileAgeCompatibilityPostgres(database.pool);
    database.exec("BEGIN IMMEDIATE");
    try {
        if (!database.prepare("SELECT 1 FROM schema_migrations WHERE version = 6").get()) {
            throw new Error("Migration version 6 must be applied before profile compatibility migration version 7.");
        }
        if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = 7").get()) {
            database.exec("COMMIT");
            return false;
        }

        const tableExists = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get("user_fitness_profiles");
        if (!tableExists) throw new Error("Exercise Planner migration version 3 must be applied before profile compatibility migration version 7.");
        const columns = database.prepare("PRAGMA table_info(user_fitness_profiles)").all();
        const ageColumn = columns.find((column) => column.name === "age");
        if (ageColumn?.notnull) {
            const original = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get("user_fitness_profiles");
            if (!original?.sql) throw new Error("Could not read the fitness profile table definition for migration version 7.");

            const temporaryName = `formfit_profile_age_v7_${crypto.randomUUID().replaceAll("-", "")}`;
            const temporarySql = makeNullableAgeSqliteTable(original.sql, temporaryName);
            const quotedColumns = columns.map(({ name }) => quoteSqlIdentifier(name)).join(", ");
            const dependentObjects = database.prepare(`SELECT sql FROM sqlite_master
                WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name`).all("user_fitness_profiles");
            const previousRowCount = Number(database.prepare("SELECT COUNT(*) AS count FROM user_fitness_profiles").get().count);

            database.exec(temporarySql);
            database.exec(`INSERT INTO ${quoteSqlIdentifier(temporaryName)} (${quotedColumns})
                SELECT ${quotedColumns} FROM user_fitness_profiles`);
            database.exec("DROP TABLE user_fitness_profiles");
            database.exec(`ALTER TABLE ${quoteSqlIdentifier(temporaryName)} RENAME TO user_fitness_profiles`);
            for (const object of dependentObjects) database.exec(object.sql);

            const newRowCount = Number(database.prepare("SELECT COUNT(*) AS count FROM user_fitness_profiles").get().count);
            if (newRowCount !== previousRowCount) throw new Error("Profile compatibility migration did not preserve every profile row.");
            if (database.prepare("PRAGMA foreign_key_check").all().length) {
                throw new Error("Profile compatibility migration found a broken foreign-key reference.");
            }
        }

        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (7, ?)").run(new Date().toISOString());
        database.exec("COMMIT");
        return true;
    } catch (error) {
        database.exec("ROLLBACK");
        throw error;
    }
}

async function migrateProfileAgeCompatibilityPostgres(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const dependency = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 6");
        if (!dependency.rowCount) throw new Error("Migration version 6 must be applied before profile compatibility migration version 7.");
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 7");
        if (applied.rowCount) { await connection.query("COMMIT"); return false; }

        const table = await connection.query(`SELECT 1 FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name = 'user_fitness_profiles'`);
        if (!table.rowCount) throw new Error("Exercise Planner migration version 3 must be applied before profile compatibility migration version 7.");
        const age = await connection.query(`SELECT is_nullable FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'user_fitness_profiles' AND column_name = 'age'`);
        if (age.rows?.[0]?.is_nullable === "NO") {
            await connection.query("ALTER TABLE user_fitness_profiles ALTER COLUMN age DROP NOT NULL");
        }

        await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (7, NOW())");
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally { connection.release(); }
}

function migratePlannerOwnershipCompatibility(database) {
    if (database?.__formfitPostgres) return migratePlannerOwnershipCompatibilityPostgres(database.pool);
    database.exec("BEGIN IMMEDIATE");
    try {
        if (!database.prepare("SELECT 1 FROM schema_migrations WHERE version = 7").get()) {
            throw new Error("Migration version 7 must be applied before planner ownership compatibility migration version 8.");
        }
        if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = 8").get()) {
            database.exec("COMMIT");
            return false;
        }

        const requiredColumns = {
            exercise_plans: ["id", "user_id"],
            planned_workout_days: ["id", "plan_id", "user_id"],
            planned_exercises: ["id", "day_id", "plan_id", "user_id", "exercise_id"],
            exercise_completions: ["id", "user_id", "plan_id", "planned_exercise_id", "exercise_id"]
        };
        for (const [table, expected] of Object.entries(requiredColumns)) {
            const columns = new Set(database.prepare("PRAGMA table_info(" + quoteSqlIdentifier(table) + ")").all().map(({ name }) => name));
            if (expected.some((column) => !columns.has(column))) {
                throw new Error("SQLite planner schema is missing required ownership columns; version 8 cannot safely repair this database automatically.");
            }
        }
        const hasForeignKey = (sourceTable, targetTable, columns, onDelete) => {
            const rows = database.prepare("PRAGMA foreign_key_list(" + quoteSqlIdentifier(sourceTable) + ")").all();
            const groups = new Map();
            for (const row of rows) {
                if (!groups.has(row.id)) groups.set(row.id, []);
                groups.get(row.id).push(row);
            }
            return [...groups.values()].some((group) => {
                const ordered = group.sort((left, right) => left.seq - right.seq);
                return ordered.length === columns.length && ordered.every((row, index) =>
                    row.table === targetTable && row.from === columns[index][0] && row.to === columns[index][1] &&
                    String(row.on_delete).toUpperCase() === onDelete
                );
            });
        };
        const requiredForeignKeys = [
            ["planned_workout_days", "exercise_plans", [["plan_id", "id"], ["user_id", "user_id"]], "CASCADE"],
            ["planned_exercises", "planned_workout_days", [["day_id", "id"], ["plan_id", "plan_id"], ["user_id", "user_id"]], "CASCADE"],
            ["exercise_completions", "exercise_plans", [["plan_id", "id"], ["user_id", "user_id"]], "CASCADE"],
            ["exercise_completions", "planned_exercises", [["planned_exercise_id", "id"], ["plan_id", "plan_id"], ["user_id", "user_id"], ["exercise_id", "exercise_id"]], "RESTRICT"]
        ];
        if (requiredForeignKeys.some(([source, target, columns, onDelete]) => !hasForeignKey(source, target, columns, onDelete))) {
            throw new Error("SQLite planner schema is missing an approved composite ownership foreign key; version 8 cannot safely repair this database automatically.");
        }
        if (database.prepare("PRAGMA foreign_key_check").all().length) {
            throw new Error("SQLite planner ownership migration found a broken foreign-key reference.");
        }
        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (8, ?)").run(new Date().toISOString());
        database.exec("COMMIT");
        return true;
    } catch (error) {
        database.exec("ROLLBACK");
        throw error;
    }
}

async function migratePlannerOwnershipCompatibilityPostgres(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const dependency = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 7");
        if (!dependency.rowCount) {
            throw new Error("Migration version 7 must be applied before planner ownership compatibility migration version 8.");
        }
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 8");
        if (applied.rowCount) {
            await connection.query("COMMIT");
            return false;
        }

        const tables = await connection.query(`SELECT table_name FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`, [[
            "exercise_plans", "planned_workout_days", "planned_exercises", "exercise_completions"
        ]]);
        if (tables.rowCount !== 4) throw new Error("Planner migration version 3 must create all four plan tables before migration version 8.");

        // These additive columns repair early v3 installations. Their values are derived
        // from the existing parent records; no plan, exercise, or completion row is replaced.
        await connection.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_exercise_plans_id_user_v8 ON exercise_plans(id, user_id)");
        await connection.query("ALTER TABLE planned_workout_days ADD COLUMN IF NOT EXISTS user_id TEXT");
        await connection.query(`UPDATE planned_workout_days AS day
            SET user_id = plan.user_id
            FROM exercise_plans AS plan
            WHERE day.plan_id = plan.id AND day.user_id IS NULL`);
        const invalidDays = await connection.query(`SELECT COUNT(*)::INTEGER AS count
            FROM planned_workout_days AS day
            LEFT JOIN exercise_plans AS plan ON plan.id = day.plan_id
            WHERE day.user_id IS NULL OR plan.id IS NULL OR day.user_id <> plan.user_id`);
        if (Number(invalidDays.rows[0].count) > 0) {
            throw new Error("Planner migration version 8 found plan days without matching plan ownership; no schema changes were committed.");
        }
        await connection.query("ALTER TABLE planned_workout_days ALTER COLUMN user_id SET NOT NULL");
        await connection.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_planned_days_id_plan_user_v8 ON planned_workout_days(id, plan_id, user_id)");

        await connection.query("ALTER TABLE planned_exercises ADD COLUMN IF NOT EXISTS plan_id TEXT");
        await connection.query("ALTER TABLE planned_exercises ADD COLUMN IF NOT EXISTS user_id TEXT");
        await connection.query(`UPDATE planned_exercises AS exercise
            SET plan_id = day.plan_id, user_id = day.user_id
            FROM planned_workout_days AS day
            WHERE exercise.day_id = day.id AND (exercise.plan_id IS NULL OR exercise.user_id IS NULL)`);
        const invalidExercises = await connection.query(`SELECT COUNT(*)::INTEGER AS count
            FROM planned_exercises AS exercise
            LEFT JOIN planned_workout_days AS day ON day.id = exercise.day_id
            WHERE exercise.plan_id IS NULL OR exercise.user_id IS NULL OR day.id IS NULL
                OR exercise.plan_id <> day.plan_id OR exercise.user_id <> day.user_id`);
        if (Number(invalidExercises.rows[0].count) > 0) {
            throw new Error("Planner migration version 8 found exercises without matching day ownership; no schema changes were committed.");
        }
        await connection.query("ALTER TABLE planned_exercises ALTER COLUMN plan_id SET NOT NULL");
        await connection.query("ALTER TABLE planned_exercises ALTER COLUMN user_id SET NOT NULL");
        await connection.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_planned_exercises_id_plan_user_v8 ON planned_exercises(id, plan_id, user_id)");
        await connection.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_planned_exercises_id_plan_user_exercise_v8 ON planned_exercises(id, plan_id, user_id, exercise_id)");

        const invalidCompletions = await connection.query(`SELECT COUNT(*)::INTEGER AS count
            FROM exercise_completions AS completion
            LEFT JOIN exercise_plans AS plan ON plan.id = completion.plan_id
            LEFT JOIN planned_exercises AS exercise ON exercise.id = completion.planned_exercise_id
            WHERE plan.id IS NULL OR exercise.id IS NULL OR completion.user_id <> plan.user_id
                OR exercise.plan_id <> completion.plan_id OR exercise.user_id <> completion.user_id
                OR exercise.exercise_id <> completion.exercise_id`);
        if (Number(invalidCompletions.rows[0].count) > 0) {
            throw new Error("Planner migration version 8 found completion records that do not match their plan, owner, and exercise; no schema changes were committed.");
        }

        const addConstraintIfMissing = async (table, names, statement) => {
            const existing = await connection.query(`SELECT 1 FROM pg_constraint
                WHERE conrelid = to_regclass($1) AND conname = ANY($2::text[])`, [table, names]);
            if (!existing.rowCount) await connection.query(statement);
        };
        await addConstraintIfMissing("planned_workout_days", ["planner_v8_days_owner_fkey", "planned_workout_days_plan_id_user_id_fkey"],
            "ALTER TABLE planned_workout_days ADD CONSTRAINT planner_v8_days_owner_fkey FOREIGN KEY (plan_id, user_id) REFERENCES exercise_plans(id, user_id) ON DELETE CASCADE");
        await addConstraintIfMissing("planned_exercises", ["planner_v8_exercises_day_owner_fkey", "planned_exercises_day_id_plan_id_user_id_fkey"],
            "ALTER TABLE planned_exercises ADD CONSTRAINT planner_v8_exercises_day_owner_fkey FOREIGN KEY (day_id, plan_id, user_id) REFERENCES planned_workout_days(id, plan_id, user_id) ON DELETE CASCADE");

        // Replace the early single-column completion references with the approved
        // owner-scoped composite keys. The replacement constraints preserve every row.
        await connection.query("ALTER TABLE exercise_completions DROP CONSTRAINT IF EXISTS exercise_completions_plan_id_fkey");
        await connection.query("ALTER TABLE exercise_completions DROP CONSTRAINT IF EXISTS exercise_completions_planned_exercise_id_fkey");
        await addConstraintIfMissing("exercise_completions", ["planner_v8_completions_plan_owner_fkey", "exercise_completions_plan_id_user_id_fkey"],
            "ALTER TABLE exercise_completions ADD CONSTRAINT planner_v8_completions_plan_owner_fkey FOREIGN KEY (plan_id, user_id) REFERENCES exercise_plans(id, user_id) ON DELETE CASCADE");
        await addConstraintIfMissing("exercise_completions", ["planner_v8_completions_exercise_match_fkey", "exercise_completions_planned_exercise_id_plan_id_user_id_exercise_id_fkey"],
            "ALTER TABLE exercise_completions ADD CONSTRAINT planner_v8_completions_exercise_match_fkey FOREIGN KEY (planned_exercise_id, plan_id, user_id, exercise_id) REFERENCES planned_exercises(id, plan_id, user_id, exercise_id) ON DELETE RESTRICT");

        await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (8, NOW())");
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally { connection.release(); }
}

async function consumeGenerationAttempt(store, userId, nowMs = Date.now()) {
    if (!Number.isFinite(nowMs)) throw new TypeError("Generation attempt time must be a finite timestamp.");
    if (store?.isPostgres) return consumePostgresGenerationAttempt(store.pool, userId);
    if (store?.database?.prepare) return consumeSqliteGenerationAttempt(store.database, userId, nowMs);
    throw new TypeError("A supported FormFit database store is required.");
}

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
            isPostgres: true,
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
        store.pool = pool;
        store.ready = pool.query(POSTGRES_SCHEMA)
            .then(() => migratePostgresWorkouts(pool))
            .then(() => pool.query("DELETE FROM sessions WHERE expires_at <= $1", [new Date().toISOString()]));
        return store;
    }

    return {
        isPostgres: false,
        database,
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

function migratePlanner(database) {
    if (database?.__formfitPostgres) return migratePlannerPostgres(database.pool);
    database.exec("BEGIN IMMEDIATE");
    try {
        if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = 3").get()) {
            database.exec("COMMIT"); return false;
        }
        database.exec(PLANNER_SCHEMA);
        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (3, ?)").run(new Date().toISOString());
        database.exec("COMMIT");
        return true;
    } catch (error) { database.exec("ROLLBACK"); throw error; }
}

async function migratePlannerPostgres(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 3");
        if (applied.rowCount) { await connection.query("COMMIT"); return false; }
        await connection.query(PLANNER_SCHEMA);
        await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (3, NOW())");
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally { connection.release(); }
}

function migrateDiet(database) {
    if (database?.__formfitPostgres) return migrateDietPostgres(database.pool);
    database.exec("BEGIN IMMEDIATE");
    try {
        if (!database.prepare("SELECT 1 FROM schema_migrations WHERE version = 3").get()) {
            throw new Error("Exercise Planner migration version 3 must be applied before diet migration version 4.");
        }
        if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = 4").get()) {
            database.exec("COMMIT");
            return false;
        }
        database.exec(DIET_SCHEMA);
        database.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (4, ?)").run(new Date().toISOString());
        database.exec("COMMIT");
        return true;
    } catch (error) {
        database.exec("ROLLBACK");
        throw error;
    }
}

async function migrateDietPostgres(pool) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const plannerVersion = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 3");
        if (!plannerVersion.rowCount) {
            throw new Error("Exercise Planner migration version 3 must be applied before diet migration version 4.");
        }
        const applied = await connection.query("SELECT 1 FROM schema_migrations WHERE version = 4");
        if (applied.rowCount) {
            await connection.query("COMMIT");
            return false;
        }
        await connection.query(DIET_SCHEMA);
        await connection.query("INSERT INTO schema_migrations(version, applied_at) VALUES (4, NOW())");
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    openDatabase,
    createDatabaseStore,
    migratePlanner,
    migratePlannerPostgres,
    migrateDiet,
    migrateDietPostgres,
    migrateGenerationRateLimit,
    migrateGenerationRateLimitPostgres,
    migrateWorkoutIdempotency,
    migrateWorkoutIdempotencyPostgres,
    migrateProfileAgeCompatibility,
    migrateProfileAgeCompatibilityPostgres,
    migratePlannerOwnershipCompatibility,
    migratePlannerOwnershipCompatibilityPostgres,
    consumeGenerationAttempt,
    GENERATION_RATE_LIMIT_SCHEMA,
    POSTGRES_GENERATION_RATE_LIMIT_SCHEMA,
    WORKOUT_IDEMPOTENCY_SCHEMA,
    POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA,
    DIET_SCHEMA,
    PLANNER_SCHEMA,
    POSTGRES_SCHEMA
};
