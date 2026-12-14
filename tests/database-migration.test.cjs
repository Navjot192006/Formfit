"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const {
    openDatabase,
    migratePlanner,
    migratePlannerPostgres,
    migrateDiet,
    migrateDietPostgres,
    migrateGenerationRateLimit,
    migrateWorkoutIdempotency,
    migrateProfileAgeCompatibility,
    migrateProfileAgeCompatibilityPostgres,
    migratePlannerOwnershipCompatibility,
    migratePlannerOwnershipCompatibilityPostgres,
    DIET_SCHEMA,
    PLANNER_SCHEMA,
    POSTGRES_SCHEMA
} = require("../server/database.cjs");
const { parseArgs, safePostgresHost, runPlannerMigration, main: runPlannerCommand } = require("../server/migrate-planner.cjs");

function prepareLegacyAgeProfileDatabase(db) {
    migratePlanner(db);
    const now = "2026-12-14T00:00:00.000Z";
    db.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
        .run("legacy-profile-user", "Legacy Profile", "legacy-profile@example.test", now);
    db.exec("DROP TABLE user_fitness_profiles");
    db.exec(`CREATE TABLE user_fitness_profiles (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        age INTEGER NOT NULL CHECK (age BETWEEN 13 AND 120),
        fitness_goal TEXT NOT NULL,
        experience_level TEXT NOT NULL,
        equipment TEXT NOT NULL DEFAULT '[]',
        equipment_custom TEXT NOT NULL DEFAULT '',
        workout_days INTEGER NOT NULL,
        duration_minutes INTEGER NOT NULL,
        preferred_exercise_ids TEXT NOT NULL DEFAULT '[]',
        avoided_exercise_ids TEXT NOT NULL DEFAULT '[]',
        setting TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )`);
    db.prepare(`INSERT INTO user_fitness_profiles (
        user_id, age, fitness_goal, experience_level, equipment, workout_days,
        duration_minutes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run("legacy-profile-user", 28, "strength", "beginner", '["bodyweight"]', 3, 45, now, now);
    db.exec("CREATE INDEX legacy_profile_setting ON user_fitness_profiles(setting)");
    db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (4, ?), (5, ?), (6, ?)")
        .run(now, now, now);
}

test("SQLite migration expands exercises and duration fields without losing existing rows", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-migration-"));
    const filename = path.join(folder, "legacy.sqlite");
    const old = new DatabaseSync(filename);
    old.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE users (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
            password_hash TEXT, password_salt TEXT, provider TEXT NOT NULL DEFAULT 'password',
            picture TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
        );
        CREATE TABLE sessions (
            token_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
            guest_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
        );
        CREATE TABLE workouts (
            id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
            guest_id TEXT, date TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
            exercise TEXT NOT NULL CHECK (exercise IN ('squat', 'bicep-curl')),
            form_score REAL, rep_count INTEGER NOT NULL DEFAULT 0, range_of_motion REAL,
            tempo REAL, legacy_id TEXT
        );
        CREATE TABLE workout_reps (
            workout_id TEXT NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
            rep_number INTEGER NOT NULL, PRIMARY KEY (workout_id, rep_number)
        );
        INSERT INTO users (id, name, email, created_at) VALUES ('u1', 'Test User', 'test@example.test', '2025-01-01T00:00:00.000Z');
        INSERT INTO workouts (id, guest_id, date, exercise, rep_count) VALUES ('w1', 'guest-1', '2025-01-01T00:00:00.000Z', 'squat', 1);
        INSERT INTO workout_reps (workout_id, rep_number) VALUES ('w1', 1);
    `);
    old.close();

    let db = openDatabase(filename);
    try {
        const original = db.prepare("SELECT id, exercise, rep_count FROM workouts WHERE id = 'w1'").get();
        assert.equal(original.id, "w1");
        assert.equal(original.exercise, "squat");
        assert.equal(original.rep_count, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workout_reps WHERE workout_id = 'w1'").get().count, 1);
        assert.equal(db.prepare("SELECT role FROM users WHERE id = 'u1'").get().role, "student");
        db.prepare("UPDATE workouts SET details_json = ? WHERE id = 'w1'").run(JSON.stringify({ completedReps: 1 }));
        db.prepare("UPDATE workout_reps SET metrics_json = ? WHERE workout_id = 'w1' AND rep_number = 1")
            .run(JSON.stringify({ topElbowAngle: 170 }));
        assert.deepEqual(JSON.parse(db.prepare("SELECT details_json FROM workouts WHERE id = 'w1'").get().details_json), { completedReps: 1 });
        assert.deepEqual(JSON.parse(db.prepare("SELECT metrics_json FROM workout_reps WHERE workout_id = 'w1' AND rep_number = 1").get().metrics_json), { topElbowAngle: 170 });

        db.prepare("INSERT INTO workouts (id, guest_id, date, exercise, rep_count, duration_seconds, best_hold_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run("w2", "guest-1", "2025-01-02T00:00:00.000Z", "plank", 0, 25, 18);
        const plank = db.prepare("SELECT duration_seconds, best_hold_seconds FROM workouts WHERE id = 'w2'").get();
        assert.equal(plank.duration_seconds, 25);
        assert.equal(plank.best_hold_seconds, 18);
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
        assert.deepEqual(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => row.version), [1, 2]);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'exercise_plans'").get(), undefined);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'diet_plans'").get(), undefined);
        db.close();
        db = openDatabase(filename);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 2);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'exercise_plans'").get(), undefined);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'diet_plans'").get(), undefined);
    } finally {
        db.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test("planner tables store plans without changing analyzer workouts or allowing duplicate completions", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-planner-schema-"));
    const filename = path.join(folder, "planner.sqlite");
    const db = openDatabase(filename);
    try {
        migratePlanner(db);
        const now = "2026-12-12T00:00:00.000Z";
        db.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
            .run("u1", "Test User", "planner@example.test", now);
        db.prepare(`INSERT INTO workouts (id, user_id, date, exercise, rep_count) VALUES (?, ?, ?, ?, ?)`)
            .run("w-existing", "u1", now, "squat", 3);

        db.prepare(`INSERT INTO user_fitness_profiles (
            user_id, fitness_goal, experience_level, equipment, workout_days, duration_minutes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
            "u1", "strength", "beginner", '["dumbbells"]', 3, 45, now, now
        );

        db.prepare(`INSERT INTO exercise_plans (
            id, user_id, name, creation_method, start_date, end_date, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            "plan-1", "u1", "Week 1", "manual", "2026-12-07", "2026-12-13", "active", now, now
        );

        assert.throws(() => {
            db.prepare(`INSERT INTO exercise_plans (
                id, user_id, name, creation_method, start_date, end_date, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                "plan-2", "u1", "Week 2", "ai", "2026-12-14", "2026-12-20", "active", now, now
            );
        });

        db.prepare(`INSERT INTO planned_workout_days (id, plan_id, user_id, day_of_week, is_rest_day, title, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run("day-mon", "plan-1", "u1", 0, 0, "Push", 0);
        db.prepare(`INSERT INTO planned_exercises (id, day_id, plan_id, user_id, exercise_id, sort_order, sets, reps, rest_seconds)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run("pe-1", "day-mon", "plan-1", "u1", "squat", 0, 3, 12, 60);

        db.prepare(`INSERT INTO exercise_completions (
            id, user_id, plan_id, planned_exercise_id, exercise_id, workout_id, source, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
            "c1", "u1", "plan-1", "pe-1", "squat", "w-existing", "analyzer", now
        );

        assert.throws(() => {
            db.prepare(`INSERT INTO exercise_completions (
                id, user_id, plan_id, planned_exercise_id, exercise_id, source, completed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
                "c2", "u1", "plan-1", "pe-1", "squat", "manual", now
            );
        });

        assert.throws(() => {
            db.prepare("DELETE FROM planned_exercises WHERE id = ?").run("pe-1");
        });

        assert.equal(db.prepare("SELECT exercise FROM workouts WHERE id = 'w-existing'").get().exercise, "squat");
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 1);
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
        db.prepare("DELETE FROM exercise_completions WHERE id = 'c1'").run();
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workouts WHERE id = 'w-existing'").get().count, 1);
        assert.equal(migratePlanner(db), false);
        assert.deepEqual(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => row.version), [1, 2, 3]);
    } finally {
        db.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test("planner migration rejects cross-user plan and exercise completion references", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-planner-owner-"));
    const db = openDatabase(path.join(folder, "owner.sqlite"));
    try {
        migratePlanner(db);
        const now = new Date().toISOString();
        for (const id of ["u1", "u2"]) db.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)").run(id, "Test User", `${id}@example.test`, now);
        db.prepare("INSERT INTO exercise_plans (id,user_id,name,creation_method,start_date,end_date,created_at,updated_at) VALUES ('p1','u1','Plan','manual','2026-12-07','2026-12-13',?,?)").run(now, now);
        db.prepare("INSERT INTO planned_workout_days (id,plan_id,user_id,day_of_week) VALUES ('d1','p1','u1',0)").run();
        db.prepare("INSERT INTO planned_exercises (id,day_id,plan_id,user_id,exercise_id,sets,reps) VALUES ('e1','d1','p1','u1','squat',3,10)").run();
        assert.throws(() => db.prepare("INSERT INTO exercise_completions (id,user_id,plan_id,planned_exercise_id,exercise_id,source,completed_at) VALUES ('c1','u2','p1','e1','squat','manual',?)").run(now));
        assert.throws(() => db.prepare("INSERT INTO exercise_completions (id,user_id,plan_id,planned_exercise_id,exercise_id,source,completed_at) VALUES ('c2','u1','p1','missing','squat','manual',?)").run(now));
    } finally { db.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});

test("failed SQLite planner migration rolls back its tables and version", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-planner-rollback-"));
    const db = openDatabase(path.join(folder, "rollback.sqlite"));
    try {
        db.exec("CREATE TRIGGER reject_planner_version BEFORE INSERT ON schema_migrations WHEN NEW.version = 3 BEGIN SELECT RAISE(ABORT, 'forced migration failure'); END;");
        assert.throws(() => migratePlanner(db));
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='exercise_plans'").get(), undefined);
        assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version=3").get(), undefined);
    } finally { db.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});

test("SQLite diet migration version 4 is explicit, owner-scoped, and preserves planner/workout data", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-diet-migration-"));
    const db = openDatabase(path.join(folder, "diet.sqlite"));
    try {
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='diet_plans'").get(), undefined);
        migratePlanner(db);
        db.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
            .run("diet-user", "Diet User", "diet@example.test", new Date().toISOString());
        db.prepare("INSERT INTO workouts (id,user_id,date,exercise,rep_count) VALUES (?,?,?,?,?)")
            .run("diet-workout", "diet-user", new Date().toISOString(), "squat", 1);
        assert.equal(migrateDiet(db), true);
        assert.equal(migrateDiet(db), false);
        assert.deepEqual(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(({ version }) => version), [1, 2, 3, 4]);
        const columns = db.prepare("PRAGMA table_info(diet_plans)").all().map(({ name }) => name);
        assert.deepEqual(columns, ["id", "user_id", "content_hash", "plan_json", "created_at"]);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 1);
        assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

        const insert = db.prepare("INSERT INTO diet_plans (id,user_id,content_hash,plan_json,created_at) VALUES (?,?,?,?,?)");
        insert.run("dp1", "diet-user", "a".repeat(64), '{"period":"one-day"}', "2026-12-13T00:00:00.000Z");
        assert.throws(() => insert.run("dp2", "diet-user", "a".repeat(64), '{"period":"one-day"}', "2026-12-13T00:00:00.000Z"));
        assert.throws(() => insert.run("dp3", "other-user", "b".repeat(64), '{"period":"one-day"}', "2026-12-13T00:00:00.000Z"));
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM diet_plans WHERE user_id = ?").get("diet-user").count, 1);
        db.prepare("DELETE FROM users WHERE id = ?").run("diet-user");
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM diet_plans").get().count, 0);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 0);
    } finally { db.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});

test("diet migration requires planner version 3 and rolls back its DDL and version 4 on failure", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-diet-rollback-"));
    const db = openDatabase(path.join(folder, "diet-rollback.sqlite"));
    try {
        assert.throws(() => migrateDiet(db), /version 3 must be applied/);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='diet_plans'").get(), undefined);
        migratePlanner(db);
        db.exec("CREATE TRIGGER reject_diet_version BEFORE INSERT ON schema_migrations WHEN NEW.version = 4 BEGIN SELECT RAISE(ABORT, 'forced diet migration failure'); END;");
        assert.throws(() => migrateDiet(db));
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='diet_plans'").get(), undefined);
        assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version=4").get(), undefined);
        assert.deepEqual(db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map(({ version }) => version), [1, 2, 3]);
    } finally { db.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});

test("PostgreSQL diet migration is explicit, transactional, and absent from normal startup schema", async () => {
    assert.doesNotMatch(POSTGRES_SCHEMA, /CREATE TABLE IF NOT EXISTS diet_plans/i);
    assert.match(DIET_SCHEMA, /UNIQUE \(user_id, content_hash\)/);
    assert.match(DIET_SCHEMA, /REFERENCES users\(id\) ON DELETE CASCADE/);
    const calls = [];
    const pool = { async connect() { return { async query(sql) {
        calls.push(sql);
        if (sql.includes("version = 3")) return { rowCount: 1 };
        if (sql.includes("version = 4")) return { rowCount: 0 };
        return { rowCount: 1 };
    }, release() {} }; } };
    assert.equal(await migrateDietPostgres(pool), true);
    assert.ok(calls.includes("BEGIN"));
    assert.ok(calls.includes(DIET_SCHEMA));
    assert.ok(calls.some((sql) => sql.includes("VALUES (4, NOW())")));
    assert.ok(calls.includes("COMMIT"));

    const failedCalls = [];
    const failingPool = { async connect() { return { async query(sql) {
        failedCalls.push(sql);
        if (sql.includes("version = 3")) return { rowCount: 1 };
        if (sql.includes("version = 4")) return { rowCount: 0 };
        if (sql === DIET_SCHEMA) throw new Error("forced PostgreSQL diet DDL failure");
        return { rowCount: 1 };
    }, release() {} }; } };
    await assert.rejects(migrateDietPostgres(failingPool), /forced PostgreSQL diet DDL failure/);
    assert.ok(failedCalls.includes("ROLLBACK"));
    assert.equal(failedCalls.some((sql) => sql.includes("VALUES (4, NOW())")), false);
});

test("PostgreSQL planner migration is transactional and startup schema excludes planner DDL", async () => {
    assert.doesNotMatch(POSTGRES_SCHEMA, /CREATE TABLE IF NOT EXISTS exercise_plans/i);
    assert.match(PLANNER_SCHEMA, /FOREIGN KEY \(planned_exercise_id, plan_id, user_id, exercise_id\)/);
    const calls = [];
    const pool = { async connect() { return { async query(sql) { calls.push(sql); if (sql.includes("SELECT 1")) return { rowCount: 0 }; return { rowCount: 1 }; }, release() {} }; } };
    assert.equal(await migratePlannerPostgres(pool), true);
    assert.ok(calls.includes("BEGIN"));
    assert.ok(calls.includes("COMMIT"));
    assert.ok(calls.some((sql) => sql.includes("VALUES (3, NOW())")));
    const failedCalls = [];
    const failingPool = { async connect() { return { async query(sql) { failedCalls.push(sql); if (sql === PLANNER_SCHEMA) throw new Error("forced PostgreSQL DDL failure"); if (sql.includes("SELECT 1")) return { rowCount: 0 }; return { rowCount: 1 }; }, release() {} }; } };
    await assert.rejects(migratePlannerPostgres(failingPool), /forced PostgreSQL DDL failure/);
    assert.ok(failedCalls.includes("ROLLBACK"));
    assert.equal(failedCalls.some((sql) => sql.includes("VALUES (3, NOW())")), false);
});

test("planner command requires an explicit valid target and PostgreSQL confirmation", () => {
    assert.throws(() => parseArgs([]), /exactly one target/);
    assert.throws(() => parseArgs(["--target=remote"]), /Invalid target/);
    assert.throws(() => parseArgs(["--target=postgres"]), /confirm-postgres/);
    assert.throws(() => parseArgs(["--target=sqlite", "--confirm-postgres"]), /Do not use/);
    assert.deepEqual(parseArgs(["--target=sqlite"]), { target: "sqlite" });
    assert.deepEqual(parseArgs(["--target=postgres", "--confirm-postgres"]), { target: "postgres" });
    assert.deepEqual(parseArgs(["--target=sqlite", "--migration=diet"]), { target: "sqlite", migration: "diet" });
    assert.throws(() => parseArgs(["--target=sqlite", "--migration=unknown"]), /Invalid migration/);
});

test("diet migration CLI reuses explicit target safety and selects migration version 4", async () => {
    let selectedMigration = "";
    let openedPath = "";
    const result = await runPlannerMigration({ target: "sqlite", migration: "diet", sqlitePath: "isolated-diet.sqlite" }, {
        openSqlite: (filename) => { openedPath = filename; return { exec() {}, close() {} }; },
        migrateDiet: () => { selectedMigration = "diet"; return true; }
    });
    assert.equal(result, true);
    assert.equal(openedPath, "isolated-diet.sqlite");
    assert.equal(selectedMigration, "diet");
    await assert.rejects(runPlannerMigration({ target: "postgres", migration: "diet" }, {}), /confirm-postgres/);
});

test("planner command accepts a non-empty custom SQLite path and rejects invalid path arguments", async () => {
    const selectedPath = "C:\\temp\\formfit-planner-test.sqlite";
    assert.deepEqual(parseArgs(["--target=sqlite", `--db-path=${selectedPath}`]), {
        target: "sqlite",
        dbPath: selectedPath
    });
    assert.throws(() => parseArgs(["--target=sqlite", "--db-path="]), /non-empty path/);
    assert.throws(() => parseArgs(["--target=sqlite", "--db-path=   "]), /non-empty path/);
    assert.throws(() => parseArgs(["--target=sqlite", "--db-path=one", "--db-path=two"]), /only once/);
    assert.throws(() => parseArgs(["--target=postgres", "--confirm-postgres", "--db-path=local.sqlite"]), /only be used/);

    let openedPath;
    await runPlannerCommand(["--target=sqlite", `--db-path=${selectedPath}`], {}, {
        openSqlite: (filename) => {
            openedPath = filename;
            return { exec() {}, close() {} };
        },
        migrateSqlite: () => true,
        log() {}
    });
    assert.equal(openedPath, selectedPath);
});

test("planner command requires PostgreSQL configuration and prints only its host", async () => {
    let poolCreated = false;
    await assert.rejects(runPlannerMigration({ target: "postgres", confirmPostgres: true }, {
        createPool() { poolCreated = true; }
    }), /DATABASE_URL is not configured/);
    assert.equal(poolCreated, false);

    const messages = [];
    let ended = false;
    await runPlannerMigration({
        target: "postgres", confirmPostgres: true,
        databaseUrl: "postgresql://private-user:secret-pass@db.example.test:5432/formfit"
    }, {
        log: (message) => messages.push(message),
        createPool: () => ({ end: async () => { ended = true; } }),
        migratePostgres: async () => true
    });
    assert.deepEqual(messages, ["PostgreSQL migration target host: db.example.test"]);
    assert.equal(messages.join(" ").includes("secret-pass"), false);
    assert.equal(ended, true);
    assert.equal(safePostgresHost("postgresql://u:p@localhost/db"), "localhost");
});

test("planner command cleans up SQLite and PostgreSQL handles after migration failure", async () => {
    let sqliteClosed = false;
    await assert.rejects(runPlannerMigration({ target: "sqlite", sqlitePath: "isolated-test-db" }, {
        openSqlite: () => ({ exec() {}, close() { sqliteClosed = true; } }),
        migrateSqlite: () => { throw new Error("sqlite failure"); }
    }), /sqlite failure/);
    assert.equal(sqliteClosed, true);

    let poolEnded = false;
    await assert.rejects(runPlannerMigration({ target: "postgres", confirmPostgres: true, databaseUrl: "postgresql://user:pass@localhost/db" }, {
        log() {},
        createPool: () => ({ end: async () => { poolEnded = true; } }),
        migratePostgres: async () => { throw new Error("postgres failure"); }
    }), /postgres failure/);
    assert.equal(poolEnded, true);
});

test("profile compatibility migration 7 preserves legacy age data and permits age-free profile inserts in SQLite", () => {
    const db = openDatabase(":memory:");
    try {
        prepareLegacyAgeProfileDatabase(db);
        assert.equal(migrateProfileAgeCompatibility(db), true);

        const ageColumn = db.prepare("PRAGMA table_info(user_fitness_profiles)").all().find(({ name }) => name === "age");
        assert.equal(ageColumn.notnull, 0);
        assert.equal(db.prepare("SELECT age FROM user_fitness_profiles WHERE user_id = ?").get("legacy-profile-user").age, 28);
        assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get("legacy_profile_setting"));
        assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 7").get() !== undefined, true);

        const now = "2026-12-14T00:01:00.000Z";
        db.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
            .run("new-profile-user", "New Profile", "new-profile@example.test", now);
        db.prepare(`INSERT INTO user_fitness_profiles (
            user_id, fitness_goal, experience_level, workout_days, duration_minutes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run("new-profile-user", "general-fitness", "beginner", 3, 45, now, now);
        assert.equal(db.prepare("SELECT age FROM user_fitness_profiles WHERE user_id = ?").get("new-profile-user").age, null);
        assert.equal(migrateProfileAgeCompatibility(db), false);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM user_fitness_profiles").get().count, 2);
    } finally {
        db.close();
    }
});

test("profile compatibility migration 7 rolls back SQLite schema changes when migration recording fails", () => {
    const db = openDatabase(":memory:");
    try {
        prepareLegacyAgeProfileDatabase(db);
        db.exec(`CREATE TRIGGER reject_profile_compatibility_version
            BEFORE INSERT ON schema_migrations WHEN NEW.version = 7
            BEGIN SELECT RAISE(ABORT, 'forced profile compatibility migration failure'); END`);

        assert.throws(() => migrateProfileAgeCompatibility(db), /forced profile compatibility migration failure/);
        const ageColumn = db.prepare("PRAGMA table_info(user_fitness_profiles)").all().find(({ name }) => name === "age");
        assert.equal(ageColumn.notnull, 1);
        assert.equal(db.prepare("SELECT age FROM user_fitness_profiles WHERE user_id = ?").get("legacy-profile-user").age, 28);
        assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 7").get(), undefined);
        assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get("legacy_profile_setting") !== undefined, true);
    } finally {
        db.close();
    }
});

test("PostgreSQL profile compatibility migration 7 only relaxes a legacy age constraint transactionally", async () => {
    const calls = [];
    let released = false;
    const pool = { async connect() { return {
        async query(sql) {
            const normalized = sql.replace(/\s+/g, " ").trim();
            calls.push(normalized);
            if (normalized.includes("schema_migrations WHERE version = 6")) return { rowCount: 1 };
            if (normalized.includes("schema_migrations WHERE version = 7")) return { rowCount: 0 };
            if (normalized.includes("information_schema.tables")) return { rowCount: 1 };
            if (normalized.includes("information_schema.columns")) return { rowCount: 1, rows: [{ is_nullable: "NO" }] };
            return { rowCount: 1 };
        },
        release() { released = true; }
    }; } };

    assert.equal(await migrateProfileAgeCompatibilityPostgres(pool), true);
    assert.ok(calls.includes("ALTER TABLE user_fitness_profiles ALTER COLUMN age DROP NOT NULL"));
    assert.ok(calls.includes("INSERT INTO schema_migrations(version, applied_at) VALUES (7, NOW())"));
    assert.ok(calls.includes("COMMIT"));
    assert.equal(released, true);

    const failureCalls = [];
    const failingPool = { async connect() { return {
        async query(sql) {
            const normalized = sql.replace(/\s+/g, " ").trim();
            failureCalls.push(normalized);
            if (normalized.includes("schema_migrations WHERE version = 6")) return { rowCount: 1 };
            if (normalized.includes("schema_migrations WHERE version = 7")) return { rowCount: 0 };
            if (normalized.includes("information_schema.tables")) return { rowCount: 1 };
            if (normalized.includes("information_schema.columns")) return { rowCount: 1, rows: [{ is_nullable: "NO" }] };
            if (normalized.startsWith("ALTER TABLE")) throw new Error("forced profile compatibility DDL failure");
            return { rowCount: 1 };
        },
        release() {}
    }; } };
    await assert.rejects(migrateProfileAgeCompatibilityPostgres(failingPool), /forced profile compatibility DDL failure/);
    assert.ok(failureCalls.includes("ROLLBACK"));
    assert.equal(failureCalls.some((sql) => sql.includes("VALUES (7, NOW())")), false);
});

test("profile compatibility migration 7 is an explicit CLI choice", async () => {
    assert.deepEqual(parseArgs(["--target=sqlite", "--migration=profile-age-compatibility"]), {
        target: "sqlite",
        migration: "profile-age-compatibility"
    });
    let selected = "";
    await runPlannerMigration({ target: "sqlite", migration: "profile-age-compatibility", sqlitePath: "isolated-profile.sqlite" }, {
        openSqlite: () => ({ exec() {}, close() {} }),
        migrateProfileAgeCompatibility: () => { selected = "profile-age-compatibility"; return true; }
    });
    assert.equal(selected, "profile-age-compatibility");
    await assert.rejects(runPlannerMigration({ target: "postgres", migration: "profile-age-compatibility" }, {}), /confirm-postgres/);
});

test("planner ownership compatibility migration 8 is idempotent on a complete SQLite planner and preserves rows", () => {
    const db = openDatabase(":memory:");
    try {
        migratePlanner(db);
        migrateDiet(db);
        migrateGenerationRateLimit(db);
        migrateWorkoutIdempotency(db);
        migrateProfileAgeCompatibility(db);
        const now = "2026-12-14T00:00:00.000Z";
        db.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
            .run("planner-v8-user", "Planner V8", "planner-v8@example.test", now);
        db.prepare(`INSERT INTO exercise_plans
            (id,user_id,name,fitness_goal,experience_level,creation_method,start_date,end_date,status,notes,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
            .run("planner-v8-plan", "planner-v8-user", "V8 plan", "strength", "beginner", "manual", "2026-12-13", "2026-12-19", "draft", "", now, now);
        db.prepare(`INSERT INTO planned_workout_days
            (id,plan_id,user_id,day_of_week,is_rest_day,title,sort_order) VALUES (?,?,?,?,?,?,?)`)
            .run("planner-v8-day", "planner-v8-plan", "planner-v8-user", 0, 1, "Rest", 0);

        assert.equal(migratePlannerOwnershipCompatibility(db), true);
        assert.equal(migratePlannerOwnershipCompatibility(db), false);
        assert.equal(db.prepare("SELECT user_id FROM planned_workout_days WHERE id = ?").get("planner-v8-day").user_id, "planner-v8-user");
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM exercise_plans").get().count, 1);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM planned_workout_days").get().count, 1);
        assert.ok(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 8").get());
    } finally {
        db.close();
    }
});

test("planner ownership compatibility migration 8 refuses incomplete SQLite schema without recording success", () => {
    const db = openDatabase(":memory:");
    try {
        db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES (7,?)").run("2026-12-14T00:00:00.000Z");
        db.exec(`CREATE TABLE exercise_plans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);
            CREATE TABLE planned_workout_days (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL);
            CREATE TABLE planned_exercises (id TEXT PRIMARY KEY, day_id TEXT NOT NULL, plan_id TEXT NOT NULL, user_id TEXT NOT NULL, exercise_id TEXT NOT NULL);
            CREATE TABLE exercise_completions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan_id TEXT NOT NULL, planned_exercise_id TEXT NOT NULL, exercise_id TEXT NOT NULL);`);
        assert.throws(() => migratePlannerOwnershipCompatibility(db), /missing required ownership columns/);
        assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 8").get(), undefined);
    } finally {
        db.close();
    }
});

test("planner ownership compatibility migration 8 does not mark SQLite complete without composite ownership foreign keys", () => {
    const db = openDatabase(":memory:");
    try {
        db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES (7,?)").run("2026-12-14T00:00:00.000Z");
        db.exec(`CREATE TABLE exercise_plans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL);
            CREATE TABLE planned_workout_days (id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, user_id TEXT NOT NULL);
            CREATE TABLE planned_exercises (id TEXT PRIMARY KEY, day_id TEXT NOT NULL, plan_id TEXT NOT NULL, user_id TEXT NOT NULL, exercise_id TEXT NOT NULL);
            CREATE TABLE exercise_completions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, plan_id TEXT NOT NULL, planned_exercise_id TEXT NOT NULL, exercise_id TEXT NOT NULL);`);
        assert.throws(() => migratePlannerOwnershipCompatibility(db), /missing an approved composite ownership foreign key/);
        assert.equal(db.prepare("SELECT 1 FROM schema_migrations WHERE version = 8").get(), undefined);
    } finally {
        db.close();
    }
});

test("PostgreSQL planner ownership migration 8 backfills ownership and adds composite constraints transactionally", async () => {
    const calls = [];
    let released = false;
    const pool = { async connect() { return {
        async query(sql, values) {
            const normalized = sql.replace(/\s+/g, " ").trim();
            calls.push({ sql: normalized, values });
            if (normalized.includes("schema_migrations WHERE version = 7")) return { rowCount: 1, rows: [{}] };
            if (normalized.includes("schema_migrations WHERE version = 8")) return { rowCount: 0, rows: [] };
            if (normalized.includes("information_schema.tables")) return { rowCount: 4, rows: [] };
            if (normalized.includes("WHERE day.user_id IS NULL")) return { rowCount: 1, rows: [{ count: 0 }] };
            if (normalized.includes("WHERE exercise.plan_id IS NULL")) return { rowCount: 1, rows: [{ count: 0 }] };
            if (normalized.includes("WHERE plan.id IS NULL OR exercise.id IS NULL")) return { rowCount: 1, rows: [{ count: 0 }] };
            if (normalized.includes("FROM pg_constraint")) return { rowCount: 0, rows: [] };
            return { rowCount: 1, rows: [] };
        },
        release() { released = true; }
    }; } };

    assert.equal(await migratePlannerOwnershipCompatibilityPostgres(pool), true);
    const sql = calls.map(({ sql: statement }) => statement);
    assert.ok(sql.indexOf("UPDATE planned_workout_days AS day SET user_id = plan.user_id FROM exercise_plans AS plan WHERE day.plan_id = plan.id AND day.user_id IS NULL") <
        sql.indexOf("ALTER TABLE planned_workout_days ALTER COLUMN user_id SET NOT NULL"));
    assert.ok(sql.some((statement) => statement.includes("ADD COLUMN IF NOT EXISTS plan_id TEXT")));
    assert.ok(sql.some((statement) => statement.includes("FOREIGN KEY (plan_id, user_id) REFERENCES exercise_plans(id, user_id) ON DELETE CASCADE")));
    assert.ok(sql.some((statement) => statement.includes("FOREIGN KEY (planned_exercise_id, plan_id, user_id, exercise_id) REFERENCES planned_exercises(id, plan_id, user_id, exercise_id) ON DELETE RESTRICT")));
    assert.ok(sql.includes("INSERT INTO schema_migrations(version, applied_at) VALUES (8, NOW())"));
    assert.ok(sql.includes("COMMIT"));
    assert.equal(released, true);

    const failedCalls = [];
    const failingPool = { async connect() { return {
        async query(statement) {
            const normalized = statement.replace(/\s+/g, " ").trim();
            failedCalls.push(normalized);
            if (normalized.includes("schema_migrations WHERE version = 7")) return { rowCount: 1, rows: [{}] };
            if (normalized.includes("schema_migrations WHERE version = 8")) return { rowCount: 0, rows: [] };
            if (normalized.includes("information_schema.tables")) return { rowCount: 4, rows: [] };
            if (normalized.includes("WHERE day.user_id IS NULL")) return { rowCount: 1, rows: [{ count: 0 }] };
            if (normalized.includes("WHERE exercise.plan_id IS NULL")) return { rowCount: 1, rows: [{ count: 1 }] };
            return { rowCount: 1, rows: [] };
        },
        release() {}
    }; } };
    await assert.rejects(migratePlannerOwnershipCompatibilityPostgres(failingPool), /without matching day ownership/);
    assert.ok(failedCalls.includes("ROLLBACK"));
    assert.equal(failedCalls.some((statement) => statement.includes("VALUES (8, NOW())")), false);
});

test("planner ownership compatibility migration 8 is selected explicitly by the CLI", async () => {
    assert.deepEqual(parseArgs(["--target=sqlite", "--migration=planner-ownership-compatibility"]), {
        target: "sqlite",
        migration: "planner-ownership-compatibility"
    });
    let selected = "";
    await runPlannerMigration({ target: "sqlite", migration: "planner-ownership-compatibility", sqlitePath: "isolated-planner-v8.sqlite" }, {
        openSqlite: () => ({ exec() {}, close() {} }),
        migratePlannerOwnershipCompatibility: () => { selected = "planner-ownership-compatibility"; return true; }
    });
    assert.equal(selected, "planner-ownership-compatibility");
    await assert.rejects(runPlannerMigration({ target: "postgres", migration: "planner-ownership-compatibility" }, {}), /confirm-postgres/);
});
