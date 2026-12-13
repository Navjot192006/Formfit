"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
    openDatabase,
    createDatabaseStore,
    migratePlanner,
    migrateDiet,
    migrateGenerationRateLimit,
    migrateGenerationRateLimitPostgres,
    migrateWorkoutIdempotency,
    migrateWorkoutIdempotencyPostgres,
    WORKOUT_IDEMPOTENCY_SCHEMA,
    POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA,
    consumeGenerationAttempt,
    GENERATION_RATE_LIMIT_SCHEMA,
    POSTGRES_GENERATION_RATE_LIMIT_SCHEMA,
    POSTGRES_SCHEMA
} = require("../server/database.cjs");
const { parseArgs, runPlannerMigration } = require("../server/migrate-planner.cjs");

function readySqlite() {
    const database = openDatabase(":memory:");
    migratePlanner(database);
    migrateDiet(database);
    migrateGenerationRateLimit(database);
    database.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
        .run("rate-user", "Rate User", "rate@example.test", new Date().toISOString());
    return { database, store: createDatabaseStore(database) };
}

test("SQLite v5 migration is explicit, idempotent, and rolls back safely", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-rate-migration-"));
    const database = openDatabase(path.join(folder, "migration.sqlite"));
    try {
        assert.equal(database.prepare("SELECT name FROM sqlite_master WHERE name='ai_generation_attempts'").get(), undefined);
        assert.throws(() => migrateGenerationRateLimit(database), /version 4 must be applied/);
        migratePlanner(database);
        migrateDiet(database);
        database.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
            .run("preserve-user", "Preserve User", "preserve@example.test", new Date().toISOString());
        database.prepare("INSERT INTO workouts (id,user_id,date,exercise,rep_count) VALUES (?,?,?,?,?)")
            .run("preserve-workout", "preserve-user", new Date().toISOString(), "squat", 1);
        assert.equal(migrateGenerationRateLimit(database), true);
        assert.equal(migrateGenerationRateLimit(database), false);
        assert.deepEqual(database.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(({ version }) => version), [1, 2, 3, 4, 5]);
        assert.deepEqual(database.prepare("PRAGMA table_info(ai_generation_attempts)").all().map(({ name }) => name), ["id", "user_id", "attempted_at"]);
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM users").get().count, 1);
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 1);

        const rollbackDb = openDatabase(path.join(folder, "rollback.sqlite"));
        try {
            migratePlanner(rollbackDb);
            migrateDiet(rollbackDb);
            rollbackDb.exec("CREATE TRIGGER reject_rate_version BEFORE INSERT ON schema_migrations WHEN NEW.version=5 BEGIN SELECT RAISE(ABORT, 'forced migration failure'); END;");
            assert.throws(() => migrateGenerationRateLimit(rollbackDb));
            assert.equal(rollbackDb.prepare("SELECT name FROM sqlite_master WHERE name='ai_generation_attempts'").get(), undefined);
            assert.equal(rollbackDb.prepare("SELECT 1 FROM schema_migrations WHERE version=5").get(), undefined);
        } finally {
            rollbackDb.close();
        }
    } finally {
        database.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test("normal startup schema excludes v5 rate-limit DDL and CLI requires the explicit migration", () => {
    assert.doesNotMatch(POSTGRES_SCHEMA, /ai_generation_attempts/i);
    assert.match(GENERATION_RATE_LIMIT_SCHEMA, /attempted_at TEXT NOT NULL/);
    assert.match(GENERATION_RATE_LIMIT_SCHEMA, /REFERENCES users\(id\) ON DELETE CASCADE/);
    assert.match(GENERATION_RATE_LIMIT_SCHEMA, /user_id, attempted_at/);
    assert.throws(() => parseArgs(["--target=sqlite", "--migration=unknown"]), /Invalid migration/);
    assert.deepEqual(parseArgs(["--target=sqlite", "--migration=rate-limit"]), { target: "sqlite", migration: "rate-limit" });
    assert.throws(() => parseArgs(["--target=postgres", "--migration=rate-limit"]), /confirm-postgres/);
});

test("v5 migration CLI selects the requested SQLite file and always closes it", async () => {
    let selectedPath = "";
    let closed = false;
    const applied = await runPlannerMigration({ target: "sqlite", migration: "rate-limit", sqlitePath: "isolated-v5.sqlite" }, {
        openSqlite(filename) {
            selectedPath = filename;
            return { exec() {}, close() { closed = true; } };
        },
        migrateGenerationRateLimit() { return true; }
    });
    assert.equal(applied, true);
    assert.equal(selectedPath, "isolated-v5.sqlite");
    assert.equal(closed, true);

    closed = false;
    await assert.rejects(runPlannerMigration({ target: "sqlite", migration: "rate-limit" }, {
        openSqlite() { return { exec() {}, close() { closed = true; } }; },
        migrateGenerationRateLimit() { throw new Error("isolated v5 failure"); }
    }), /isolated v5 failure/);
    assert.equal(closed, true);
    await assert.rejects(runPlannerMigration({ target: "postgres", migration: "rate-limit" }, {}), /confirm-postgres/);
});

test("SQLite generation attempts enforce five shared attempts and expire after sixty minutes", async () => {
    const { database, store } = readySqlite();
    try {
        const start = Date.parse("2026-12-13T10:00:00.000Z");
        for (let index = 0; index < 5; index += 1) {
            const result = await consumeGenerationAttempt(store, "rate-user", start + index * 1000);
            assert.equal(result.allowed, true);
        }
        const blocked = await consumeGenerationAttempt(store, "rate-user", start + 5000);
        assert.equal(blocked.allowed, false);
        assert.equal(blocked.remaining, 0);
        assert.equal(blocked.retryAfterSeconds, 3595);
        const nearExpiry = await consumeGenerationAttempt(store, "rate-user", start + 60 * 60 * 1000 - 200);
        assert.equal(nearExpiry.allowed, false);
        assert.equal(nearExpiry.retryAfterSeconds, 1);
        const atExpiry = await consumeGenerationAttempt(store, "rate-user", start + 60 * 60 * 1000);
        assert.equal(atExpiry.allowed, true);
        assert.equal(atExpiry.remaining, 0);
        const afterExpiry = await consumeGenerationAttempt(store, "rate-user", start + 60 * 60 * 1000 + 1000);
        assert.deepEqual(afterExpiry, { allowed: true, remaining: 0 });
        const fullExpiry = await consumeGenerationAttempt(store, "rate-user", start + 60 * 60 * 1000 + 5000);
        assert.deepEqual(fullExpiry, { allowed: true, remaining: 2 });
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM ai_generation_attempts WHERE user_id=?").get("rate-user").count, 3);
    } finally {
        database.close();
    }
});

test("SQLite generation attempt counts persist after the database is reopened", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-rate-persist-"));
    const filename = path.join(folder, "persistent.sqlite");
    let database = openDatabase(filename);
    try {
        migratePlanner(database);
        migrateDiet(database);
        migrateGenerationRateLimit(database);
        database.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
            .run("persist-user", "Persist User", "persist@example.test", new Date().toISOString());
        await consumeGenerationAttempt(createDatabaseStore(database), "persist-user", Date.parse("2026-12-13T09:00:00Z"));
        database.close();
        database = openDatabase(filename);
        const result = await consumeGenerationAttempt(createDatabaseStore(database), "persist-user", Date.parse("2026-12-13T09:05:00Z"));
        assert.deepEqual(result, { allowed: true, remaining: 3 });
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM ai_generation_attempts WHERE user_id=?").get("persist-user").count, 2);
    } finally {
        database.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test("SQLite concurrent generation attempts atomically allow only five", async () => {
    const { database, store } = readySqlite();
    try {
        const now = Date.parse("2026-12-13T11:00:00.000Z");
        const results = await Promise.all(Array.from({ length: 12 }, () => consumeGenerationAttempt(store, "rate-user", now)));
        assert.equal(results.filter(({ allowed }) => allowed).length, 5);
        assert.equal(results.filter(({ allowed }) => !allowed).length, 7);
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM ai_generation_attempts WHERE user_id=?").get("rate-user").count, 5);
    } finally {
        database.close();
    }
});

function createMockPostgresPool(initialTime = "2026-12-13T12:00:00.000Z") {
    const attempts = [];
    const lockTails = new Map();
    const activeUsers = new Set();
    let maxConcurrentLocks = 0;
    const pool = {
        attempts,
        activeUsers,
        get maxConcurrentLocks() { return maxConcurrentLocks; },
        now: new Date(initialTime),
        async connect() {
            let unlock;
            let lockedUserId = null;
            let ownsLock = false;
            return {
                async query(sql, params = []) {
                    if (sql === "BEGIN") return { rowCount: 0, rows: [] };
                    if (sql.includes("FOR UPDATE")) {
                        lockedUserId = params[0];
                        const previous = lockTails.get(lockedUserId) || Promise.resolve();
                        const next = new Promise((resolve) => { unlock = resolve; });
                        lockTails.set(lockedUserId, next);
                        await previous;
                        ownsLock = true;
                        activeUsers.add(lockedUserId);
                        maxConcurrentLocks = Math.max(maxConcurrentLocks, activeUsers.size);
                        return { rowCount: 1, rows: [{ id: lockedUserId }] };
                    }
                    if (sql.includes("clock_timestamp()")) return { rowCount: 1, rows: [{ db_now: pool.now }] };
                    if (sql === "COMMIT" || sql === "ROLLBACK") {
                        if (ownsLock) {
                            ownsLock = false;
                            activeUsers.delete(lockedUserId);
                            unlock();
                            if (lockTails.get(lockedUserId) === undefined) lockTails.delete(lockedUserId);
                        }
                        return { rowCount: 0, rows: [] };
                    }
                    if (sql.startsWith("DELETE FROM ai_generation_attempts")) {
                        const [userId] = params;
                        const cutoff = Date.parse(pool.now) - 60 * 60 * 1000;
                        for (let index = attempts.length - 1; index >= 0; index -= 1) {
                            if (attempts[index].userId === userId && Date.parse(attempts[index].attempted_at) <= cutoff) attempts.splice(index, 1);
                        }
                        return { rowCount: 0, rows: [] };
                    }
                    if (sql.includes("FROM ai_generation_attempts") && sql.includes("retry_after_seconds")) {
                        const [userId] = params;
                        const cutoff = Date.parse(pool.now) - 60 * 60 * 1000;
                        const rows = attempts.filter((row) => row.userId === userId && Date.parse(row.attempted_at) > cutoff)
                            .sort((first, second) => Date.parse(first.attempted_at) - Date.parse(second.attempted_at))
                            .map(({ attempted_at }) => ({
                                attempted_at,
                                retry_after_seconds: Math.ceil((Date.parse(attempted_at) + 60 * 60 * 1000 - Date.parse(pool.now)) / 1000)
                            }));
                        return { rowCount: rows.length, rows };
                    }
                    if (sql.startsWith("INSERT INTO ai_generation_attempts")) {
                        const [id, userId, attempted_at] = params;
                        attempts.push({ id, userId, attempted_at: new Date(attempted_at).toISOString() });
                        return { rowCount: 1, rows: [] };
                    }
                    throw new Error(`Unexpected PostgreSQL SQL: ${sql}`);
                },
                release() {
                    if (ownsLock) { ownsLock = false; unlock(); }
                }
            };
        }
    };
    return pool;
}

test("PostgreSQL generation limiter serializes concurrent attempts with a user-row lock", async () => {
    const pool = createMockPostgresPool();
    const store = { isPostgres: true, pool };
    const now = Date.parse("2026-12-13T12:00:00.000Z");
    const results = await Promise.all(Array.from({ length: 12 }, () => consumeGenerationAttempt(store, "rate-user", now)));
    assert.equal(results.filter(({ allowed }) => allowed).length, 5);
    assert.equal(results.filter(({ allowed }) => !allowed).length, 7);
    assert.equal(pool.attempts.length, 5);
    pool.now = new Date(now + 60 * 60 * 1000 + 1);
    const expired = await consumeGenerationAttempt(store, "rate-user", now - 86400000);
    assert.equal(expired.allowed, true);
    assert.equal(pool.attempts.length, 1);
});

test("PostgreSQL user-row locks allow different users to proceed concurrently", async () => {
    const pool = createMockPostgresPool();
    const store = { isPostgres: true, pool };
    const users = ["row-lock-user-a", "row-lock-user-b"];
    const results = await Promise.all(users.flatMap((userId) =>
        Array.from({ length: 6 }, () => consumeGenerationAttempt(store, userId))));
    assert.equal(results.filter(({ allowed }) => allowed).length, 10);
    assert.equal(results.filter(({ allowed }) => !allowed).length, 2);
    assert.ok(pool.maxConcurrentLocks >= 2, "different user row locks should overlap");
    for (const userId of users) assert.equal(pool.attempts.filter(({ userId: id }) => id === userId).length, 5);
});

test("PostgreSQL v5 migration is transactional, idempotent, and rolled back on failure", async () => {
    assert.doesNotMatch(POSTGRES_SCHEMA, /ai_generation_attempts/i);
    assert.match(POSTGRES_GENERATION_RATE_LIMIT_SCHEMA, /attempted_at TIMESTAMPTZ NOT NULL/);
    const calls = [];
    let version5Applied = false;
    const pool = { async connect() { return { async query(sql) {
        calls.push(sql);
        if (sql.includes("version = 4")) return { rowCount: 1 };
        if (sql.includes("version = 5")) return { rowCount: version5Applied ? 1 : 0 };
        if (sql.includes("VALUES (5, NOW())")) version5Applied = true;
        return { rowCount: 1 };
    }, release() {} }; } };
    assert.equal(await migrateGenerationRateLimitPostgres(pool), true);
    assert.ok(calls.includes("BEGIN"));
    assert.ok(calls.includes(POSTGRES_GENERATION_RATE_LIMIT_SCHEMA));
    assert.ok(calls.includes("COMMIT"));
    assert.equal(await migrateGenerationRateLimitPostgres(pool), false);

    const failedCalls = [];
    const failingPool = { async connect() { return { async query(sql) {
        failedCalls.push(sql);
        if (sql.includes("version = 4")) return { rowCount: 1 };
        if (sql.includes("version = 5")) return { rowCount: 0 };
        if (sql === POSTGRES_GENERATION_RATE_LIMIT_SCHEMA) throw new Error("forced v5 DDL failure");
        return { rowCount: 1 };
    }, release() {} }; } };
    await assert.rejects(migrateGenerationRateLimitPostgres(failingPool), /forced v5 DDL failure/);
    assert.ok(failedCalls.includes("ROLLBACK"));
    assert.equal(failedCalls.some((sql) => sql.includes("VALUES (5, NOW())")), false);
});

test("SQLite migration v6 is explicit, idempotent, owner-scoped, and preserves workout history", () => {
    const { database } = readySqlite();
    try {
        database.prepare("INSERT INTO users (id,name,email,created_at) VALUES (?,?,?,?)")
            .run("other-rate-user", "Other User", "other-rate@example.test", new Date().toISOString());
        database.prepare("INSERT INTO workouts (id,user_id,date,exercise,rep_count) VALUES (?,?,?,?,?)")
            .run("old-workout", "rate-user", new Date().toISOString(), "squat", 2);
        assert.equal(migrateWorkoutIdempotency(database), true);
        assert.equal(migrateWorkoutIdempotency(database), false);
        database.prepare("INSERT INTO workout_idempotency_keys (user_id,idempotency_key,payload_hash,workout_id,created_at) VALUES (?,?,?,?,?)")
            .run("rate-user", "operation-0001", "a".repeat(64), "old-workout", new Date().toISOString());
        database.prepare("INSERT INTO workouts (id,user_id,date,exercise,rep_count) VALUES (?,?,?,?,?)")
            .run("other-workout", "other-rate-user", new Date().toISOString(), "squat", 1);
        database.prepare("INSERT INTO workouts (id,user_id,date,exercise,rep_count) VALUES (?,?,?,?,?)")
            .run("unclaimed-foreign-workout", "rate-user", new Date().toISOString(), "squat", 1);
        database.prepare("INSERT INTO workout_idempotency_keys (user_id,idempotency_key,payload_hash,workout_id,created_at) VALUES (?,?,?,?,?)")
            .run("other-rate-user", "operation-0001", "b".repeat(64), "other-workout", new Date().toISOString());
        assert.throws(() => database.prepare("INSERT INTO workout_idempotency_keys (user_id,idempotency_key,payload_hash,workout_id,created_at) VALUES (?,?,?,?,?)")
            .run("other-rate-user", "wrong-owner-0001", "c".repeat(64), "unclaimed-foreign-workout", new Date().toISOString()), /FOREIGN KEY/);
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 3);
        database.prepare("DELETE FROM workouts WHERE id = ?").run("old-workout");
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM workout_idempotency_keys WHERE workout_id = ?").get("old-workout").count, 0);
        assert.equal(database.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 2);
    } finally { database.close(); }
});

test("PostgreSQL migration v6 is transactional and separate from normal startup schema", async () => {
    assert.doesNotMatch(POSTGRES_SCHEMA, /workout_idempotency_keys/i);
    assert.match(POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA, /PRIMARY KEY \(user_id, idempotency_key\)/);
    assert.match(POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA, /CREATE UNIQUE INDEX IF NOT EXISTS idx_workouts_id_user ON workouts\(id, user_id\)/);
    assert.match(POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA, /FOREIGN KEY \(workout_id, user_id\) REFERENCES workouts\(id, user_id\) ON DELETE CASCADE/);
    assert.match(POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA, /workout_id TEXT NOT NULL UNIQUE/);
    const calls = [];
    let applied = false;
    const pool = { async connect() { return { async query(sql) {
        calls.push(sql);
        if (sql.includes("version = 5")) return { rowCount: 1 };
        if (sql.includes("version = 6")) return { rowCount: applied ? 1 : 0 };
        if (sql.includes("VALUES (6, NOW())")) applied = true;
        return { rowCount: 1 };
    }, release() {} }; } };
    assert.equal(await migrateWorkoutIdempotencyPostgres(pool), true);
    assert.ok(calls.includes(POSTGRES_WORKOUT_IDEMPOTENCY_SCHEMA));
    assert.ok(calls.includes("COMMIT"));
    assert.equal(await migrateWorkoutIdempotencyPostgres(pool), false);
});
