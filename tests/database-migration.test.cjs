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
    DIET_SCHEMA,
    PLANNER_SCHEMA,
    POSTGRES_SCHEMA
} = require("../server/database.cjs");
const { parseArgs, safePostgresHost, runPlannerMigration, main: runPlannerCommand } = require("../server/migrate-planner.cjs");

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
