"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { openDatabase } = require("../server/database.cjs");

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
        db.close();
        db = openDatabase(filename);
        assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 2);
    } finally {
        db.close();
        fs.rmSync(folder, { recursive: true, force: true });
    }
});
