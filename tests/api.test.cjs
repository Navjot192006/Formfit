"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createApp } = require("../server/app.cjs");

class ApiClient {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
        this.cookie = "";
    }

    async send(route, options = {}) {
        const headers = {};
        if (this.cookie) headers.cookie = this.cookie;
        if (options.body !== undefined) headers["content-type"] = "application/json";
        if (options.origin !== false) headers.origin = options.origin || this.baseUrl;
        const response = await fetch(this.baseUrl + route, {
            method: options.method || "GET",
            headers,
            body: options.body === undefined ? undefined : JSON.stringify(options.body)
        });
        const setCookie = response.headers.get("set-cookie");
        if (setCookie) this.cookie = setCookie.split(";")[0];
        const text = await response.text();
        const isJson = String(response.headers.get("content-type") || "").includes("application/json");
        return {
            response,
            payload: text ? (isJson ? JSON.parse(text) : text) : null
        };
    }

    async signup(email, name = "Test User", password = "Valid-pass-123") {
        return this.send("/api/auth/signup", {
            method: "POST",
            body: { name, email, password }
        });
    }

    async createWorkout(body) {
        return this.send("/api/workouts", { method: "POST", body });
    }
}

async function withServer(t, options = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "formfit-api-"));
    const app = createApp({
        dbPath: path.join(folder, "test.sqlite"),
        googleVerifier: options.googleVerifier
    });
    const server = http.createServer(app.handler);
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const client = new ApiClient("http://127.0.0.1:" + address.port);

    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        app.db.close();
        fs.rmSync(folder, { recursive: true, force: true });
    });
    return { app, client, baseUrl: client.baseUrl };
}

function sampleWorkout(extra = {}) {
    return {
        exercise: "squat",
        formScore: 88.5,
        repCount: 1,
        rangeOfMotion: 82,
        tempo: 2.4,
        reps: [{
            repNumber: 1,
            formScore: 88.5,
            rangeOfMotion: 82,
            duration: 2.4,
            confidence: 97,
            side: "left",
            depthScore: 92,
            feedback: ["Good depth"]
        }],
        title: "Leg session",
        notes: "Felt steady",
        ...extra
    };
}

test("Coach Hub returns user counts first and loads workout details only on request", async (t) => {
    const { app, baseUrl } = await withServer(t);
    const unauthenticated = new ApiClient(baseUrl);
    assert.equal((await unauthenticated.send("/api/admin/users")).response.status, 401);

    const teacher = new ApiClient(baseUrl);
    const teacherSignup = await teacher.signup("coach-hub-teacher@example.test", "Coach Hub Teacher");
    app.db.prepare("UPDATE users SET role = 'teacher' WHERE id = ?").run(teacherSignup.payload.user.id);

    const student = new ApiClient(baseUrl);
    const studentSignup = await student.signup("coach-hub-student@example.test", "Coach Hub Student");
    await student.createWorkout(sampleWorkout());
    await student.createWorkout(sampleWorkout({
        title: "Second workout",
        repCount: 2,
        reps: [
            { repNumber: 1, formScore: 80, feedback: ["Keep a steady tempo"] },
            { repNumber: 2, formScore: 85, feedback: ["Good control"] }
        ]
    }));

    assert.equal((await student.send("/api/admin/users")).response.status, 403);
    const summary = await teacher.send("/api/admin/users");
    assert.equal(summary.response.status, 200);
    const target = summary.payload.users.find((user) => user.id === studentSignup.payload.user.id);
    assert.ok(target);
    assert.equal(target.workoutCount, 2);
    assert.equal(target.repetitionCount, 3);
    assert.equal(typeof target.createdAt, "string");
    assert.equal(Object.hasOwn(target, "workouts"), false);
    assert.equal(Object.hasOwn(target, "password_hash"), false);

    const details = await teacher.send(`/api/admin/users/${encodeURIComponent(target.id)}/workouts`);
    assert.equal(details.response.status, 200);
    assert.equal(details.payload.workouts.length, 2);
    assert.deepEqual(details.payload.workouts.map((workout) => workout.reps.length).sort(), [1, 2]);
    assert.equal(details.payload.workouts.every((workout) => workout.userId === target.id), true);
    assert.equal((await student.send(`/api/admin/users/${encodeURIComponent(target.id)}/workouts`)).response.status, 403);
    assert.equal((await teacher.send("/api/admin/users/missing-user/workouts")).response.status, 404);
    const unsupported = await teacher.send(`/api/admin/users/${encodeURIComponent(target.id)}/workouts`, {
        method: "DELETE"
    });
    assert.equal(unsupported.response.status, 405);
});

test("workout CRUD persists summaries and normalized rep details", async (t) => {
    const { app, client } = await withServer(t);
    const created = await client.createWorkout(sampleWorkout());
    assert.equal(created.response.status, 201);
    assert.equal(created.payload.workout.exercise, "squat");
    assert.equal(created.payload.workout.reps[0].feedback[0], "Good depth");
    assert.equal(created.payload.workout.reps[0].confidence, 97);
    assert.equal(app.db.prepare("SELECT confidence FROM workout_reps WHERE workout_id = ?")
        .get(created.payload.workout.id).confidence, 97);
    assert.ok(created.payload.workout.id);

    const listed = await client.send("/api/workouts");
    assert.equal(listed.response.status, 200);
    assert.equal(listed.payload.workouts.length, 1);

    const fetched = await client.send("/api/workouts/" + created.payload.workout.id);
    assert.equal(fetched.response.status, 200);
    assert.equal(fetched.payload.workout.title, "Leg session");

    const updated = await client.send("/api/workouts/" + created.payload.workout.id, {
        method: "PATCH",
        body: { title: "Updated leg session", notes: "New note" }
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.payload.workout.title, "Updated leg session");
    assert.equal(updated.payload.workout.notes, "New note");

    const deleted = await client.send("/api/workouts/" + created.payload.workout.id, {
        method: "DELETE"
    });
    assert.equal(deleted.response.status, 204);
    const missing = await client.send("/api/workouts/" + created.payload.workout.id);
    assert.equal(missing.response.status, 404);
});

test("all seven exercise IDs are accepted and plank duration is stored without reps", async (t) => {
    const { app, client } = await withServer(t);
    const exercises = ["squat", "bicep-curl", "push-up", "lunge", "deadlift", "shoulder-press", "plank"];
    for (const exercise of exercises) {
        const body = exercise === "plank"
            ? { exercise, repCount: 0, reps: [], durationSeconds: 42.5, bestHoldSeconds: 28.25,
                details: { validHoldSeconds: 42.5, bestHoldSeconds: 28.25, sessionSeconds: 60, trackingInterruptions: 1, alignmentObservations: 30, alignedObservations: 27, meanBodyLineDeviation: 0.08, maxBodyLineDeviation: 0.17, meanTrackingConfidence: 92 },
                notes: "Estimated alignment recorded." }
            : {
                exercise, repCount: 1,
                details: exercise === "push-up" ? { completedReps: 1, meanElbowAngleRange: 75, meanBodyLineDeviation: 0.08, meanTrackingConfidence: 93, sessionSeconds: 20 }
                    : exercise === "lunge" ? { leftReps: 1, rightReps: 0, meanFrontKneeAngle: 100, meanHipAngle: 105, meanTrackingConfidence: 91, sessionSeconds: 20 }
                        : exercise === "deadlift" ? { completedReps: 1, meanHipAngleRange: 50, meanKneeAngleRange: 25, meanTorsoInclinationChange: 34, meanLiftingDuration: 1.4, meanLoweringDuration: 1.2, meanPauseDuration: 0.25, meanTrackingConfidence: 92, cameraViewStatus: "side-profile-likely" }
                            : exercise === "shoulder-press" ? { completedReps: 1, meanLeftTopElbowAngle: 165, meanRightTopElbowAngle: 160, meanArmElevationDifference: 5, meanPressingDuration: 1.1, meanLoweringDuration: 1.3, meanTrackingConfidence: 90 }
                                : {},
                reps: [{ repNumber: 1, duration: 1.2, side: "left", topAngle: 170, bottomAngle: 100,
                    feedback: ["Complete movement cycle"],
                    metrics: exercise === "push-up" ? { topElbowAngle: 170, bottomElbowAngle: 95, bottomShoulderAngle: 80, elbowAngleRange: 75, meanBodyLineDeviation: 0.08, maxBodyLineDeviation: 0.12, descentDurationSeconds: 0.8, ascentDurationSeconds: 0.7, trackingConfidence: 93 }
                        : exercise === "lunge" ? { frontKneeAngleAtStart: 165, frontKneeAngleAtBottom: 100, rearKneeAngleAtBottom: 140, hipAngleMinimum: 100, hipAngleMaximum: 160, torsoInclinationAtStart: 20, torsoInclinationAtBottom: 24, torsoInclinationChange: 4, descentDurationSeconds: 0.8, ascentDurationSeconds: 0.9, trackingConfidence: 91 }
                            : exercise === "deadlift" ? { startHipAngle: 120, lockoutHipAngle: 165, minimumHipAngle: 120, maximumHipAngle: 165, startKneeAngle: 145, minimumKneeAngle: 140, maximumKneeAngle: 175, torsoInclinationAtStart: 45, torsoInclinationAtLockout: 10, torsoInclinationChange: 35, liftingDurationSeconds: 1.4, loweringDurationSeconds: 1.2, pauseDurationSeconds: 0.25, trackingConfidence: 92 }
                                : exercise === "shoulder-press" ? { leftBottomElbowAngle: 110, rightBottomElbowAngle: 112, leftTopElbowAngle: 165, rightTopElbowAngle: 160, leftShoulderAngleAtTop: 150, rightShoulderAngleAtTop: 148, leftArmElevationMax: 65, rightArmElevationMax: 60, topElbowAngleDifference: 5, armElevationDifference: 5, pressingDurationSeconds: 1.1, loweringDurationSeconds: 1.3, trackingConfidence: 90 }
                                    : {}
                }]
            };
        const created = await client.createWorkout(body);
        assert.equal(created.response.status, 201, `${exercise} should be accepted`);
        assert.equal(created.payload.workout.exercise, exercise);
        if (exercise === "push-up") {
            assert.equal(created.payload.workout.reps[0].topAngle, 170);
            assert.equal(created.payload.workout.reps[0].bottomAngle, 100);
            assert.equal(created.payload.workout.details.meanElbowAngleRange, 75);
            assert.equal(created.payload.workout.reps[0].metrics.bottomElbowAngle, 95);
        }
        if (exercise === "lunge") {
            assert.equal(created.payload.workout.details.leftReps, 1);
            assert.equal(created.payload.workout.reps[0].metrics.frontKneeAngleAtBottom, 100);
        }
        if (exercise === "deadlift") {
            assert.equal(created.payload.workout.details.meanLiftingDuration, 1.4);
            assert.equal(created.payload.workout.details.meanPauseDuration, 0.25);
            assert.equal(created.payload.workout.details.cameraViewStatus, "side-profile-likely");
            assert.equal(created.payload.workout.reps[0].metrics.torsoInclinationChange, 35);
            assert.equal(created.payload.workout.reps[0].metrics.minimumKneeAngle, 140);
            assert.equal(created.payload.workout.reps[0].metrics.pauseDurationSeconds, 0.25);
        }
        if (exercise === "shoulder-press") {
            assert.equal(created.payload.workout.details.meanArmElevationDifference, 5);
            assert.equal(created.payload.workout.reps[0].metrics.rightTopElbowAngle, 160);
        }
        if (exercise === "plank") {
            assert.equal(created.payload.workout.repCount, 0);
            assert.equal(created.payload.workout.reps.length, 0);
            assert.equal(created.payload.workout.durationSeconds, 42.5);
            assert.equal(created.payload.workout.bestHoldSeconds, 28.25);
            assert.equal(created.payload.workout.details.sessionSeconds, 60);
            assert.equal(created.payload.workout.details.alignmentObservations, 30);
            assert.equal(app.db.prepare("SELECT duration_seconds, best_hold_seconds FROM workouts WHERE id = ?")
                .get(created.payload.workout.id).duration_seconds, 42.5);
        }
    }
    const invalidPlank = await client.createWorkout({
        exercise: "plank", repCount: 1, reps: [{ repNumber: 1 }], durationSeconds: 3
    });
    assert.equal(invalidPlank.response.status, 400);
    const invalidBest = await client.createWorkout({
        exercise: "plank", repCount: 0, reps: [], durationSeconds: 3, bestHoldSeconds: 4
    });
    assert.equal(invalidBest.response.status, 400);
    const unknownRepMeasurement = await client.createWorkout({
        exercise: "push-up", repCount: 1, reps: [{ repNumber: 1, metrics: { inventedScore: 93 } }]
    });
    assert.equal(unknownRepMeasurement.response.status, 400);
    const unknownWorkoutMeasurement = await client.createWorkout({
        exercise: "deadlift", repCount: 0, reps: [], details: { injuryRisk: 0 }
    });
    assert.equal(unknownWorkoutMeasurement.response.status, 400);
    const invalidViewStatus = await client.createWorkout({
        exercise: "deadlift", repCount: 0, reps: [], details: { cameraViewStatus: "perfect-view" }
    });
    assert.equal(invalidViewStatus.response.status, 400);
    const nonDeadliftViewStatus = await client.createWorkout({
        exercise: "squat", repCount: 0, reps: [], details: { cameraViewStatus: "side-profile-likely" }
    });
    assert.equal(nonDeadliftViewStatus.response.status, 400);
});

test("experimental classifier metadata is saved only as an uncalibrated confirmed choice", async (t) => {
    const { client } = await withServer(t);
    const metadata = {
        status: "candidate-needs-confirmation",
        method: "temporal-pose-rules-v1",
        predictedExercise: "squat",
        confirmedExercise: "squat",
        confidence: null,
        calibrated: false,
        manuallyCorrected: false
    };
    const saved = await client.createWorkout(sampleWorkout({ details: { classification: metadata } }));
    assert.equal(saved.response.status, 201);
    assert.deepEqual(saved.payload.workout.details.classification, metadata);

    const unsupportedConfidence = await client.createWorkout(sampleWorkout({
        details: { classification: { ...metadata, confidence: 0.91 } }
    }));
    assert.equal(unsupportedConfidence.response.status, 400);

    const mismatchedChoice = await client.createWorkout(sampleWorkout({
        details: { classification: { ...metadata, confirmedExercise: "deadlift" } }
    }));
    assert.equal(mismatchedChoice.response.status, 400);
});

test("guest workouts become account workouts at signup", async (t) => {
    const { client } = await withServer(t);
    const created = await client.createWorkout(sampleWorkout());
    assert.equal(created.response.status, 201);

    const signedUp = await client.signup("guest@example.test");
    assert.equal(signedUp.response.status, 201);
    const listed = await client.send("/api/workouts");
    assert.equal(listed.payload.workouts.length, 1);
    assert.equal(listed.payload.workouts[0].id, created.payload.workout.id);
    assert.equal(listed.payload.workouts[0].userId, signedUp.payload.user.id);
});

test("legacy workout imports preserve dates and are idempotent", async (t) => {
    const { client } = await withServer(t);
    const oldWorkout = {
        id: "legacy-session-1",
        userId: "guest",
        date: "2025-01-02T10:30:00.000Z",
        ...sampleWorkout()
    };
    const firstImport = await client.send("/api/workouts/import", {
        method: "POST",
        body: { workouts: [oldWorkout] }
    });
    assert.equal(firstImport.response.status, 200);
    assert.equal(firstImport.payload.imported, 1);

    const duplicateImport = await client.send("/api/workouts/import", {
        method: "POST",
        body: { workouts: [oldWorkout] }
    });
    assert.equal(duplicateImport.payload.imported, 0);
    const history = await client.send("/api/workouts");
    assert.equal(history.payload.workouts.length, 1);
    assert.equal(history.payload.workouts[0].date, oldWorkout.date);
});

test("account sessions are HttpOnly and workout ownership is enforced", async (t) => {
    const { baseUrl, client: first } = await withServer(t);
    const signup = await first.signup("first@example.test");
    const cookie = signup.response.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    const created = await first.createWorkout(sampleWorkout());

    const second = new ApiClient(baseUrl);
    const secondSignup = await second.signup("second@example.test");
    assert.equal(secondSignup.response.status, 201);
    assert.equal((await second.send("/api/workouts")).payload.workouts.length, 0);
    assert.equal(
        (await second.send("/api/workouts/" + created.payload.workout.id)).response.status,
        404
    );
    assert.equal(
        (await second.send("/api/workouts/" + created.payload.workout.id, { method: "DELETE" })).response.status,
        404
    );
});

test("server validation rejects malformed data and keeps SQL-like text as data", async (t) => {
    const { client } = await withServer(t);
    const invalid = await client.createWorkout(sampleWorkout({ formScore: 101 }));
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.payload.error.code, "VALIDATION_ERROR");

    const injectedText = "notes'); DROP TABLE users; --";
    const created = await client.createWorkout(sampleWorkout({ notes: injectedText }));
    assert.equal(created.response.status, 201);
    assert.equal(created.payload.workout.notes, injectedText);
    assert.equal((await client.send("/api/health")).payload.status, "ok");

    const invalidRep = await client.createWorkout(sampleWorkout({
        reps: [{ repNumber: 1, confidence: 101 }]
    }));
    assert.equal(invalidRep.response.status, 400);

    const wrongMethod = await client.send("/api/workouts", { method: "PATCH", body: {} });
    assert.equal(wrongMethod.response.status, 405);
    assert.equal(wrongMethod.response.headers.get("allow"), "GET, POST, DELETE");
});

test("static app allows its own live camera and disables microphone access", async (t) => {
    const { client } = await withServer(t);
    const page = await client.send("/");

    assert.equal(page.response.status, 200);
    assert.equal(
        page.response.headers.get("permissions-policy"),
        "camera=(self), microphone=(), geolocation=()"
    );
    assert.equal(page.response.headers.get("cache-control"), "no-store");
});

test("auth rejects invalid credentials, protects profile routes, and deletes account data", async (t) => {
    const { app, baseUrl } = await withServer(t);
    const client = new ApiClient(baseUrl);
    assert.equal((await client.send("/api/auth/profile", {
        method: "PATCH",
        body: { name: "No session" }
    })).response.status, 401);

    const signup = await client.signup("auth@example.test");
    assert.equal(signup.response.status, 201);
    assert.equal((await client.createWorkout(sampleWorkout())).response.status, 201);
    const duplicate = await client.signup("AUTH@example.test");
    assert.equal(duplicate.response.status, 409);

    const wrongPassword = await new ApiClient(baseUrl).send("/api/auth/login", {
        method: "POST",
        body: { email: "auth@example.test", password: "wrong-password" }
    });
    assert.equal(wrongPassword.response.status, 401);
    assert.equal(wrongPassword.payload.error.code, "INVALID_CREDENTIALS");

    const deleted = await client.send("/api/auth/account", { method: "DELETE" });
    assert.equal(deleted.response.status, 204);
    assert.match(deleted.response.headers.get("set-cookie"), /Max-Age=0/i);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM workouts WHERE user_id = ?")
        .get(signup.payload.user.id).count, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?")
        .get(signup.payload.user.id).count, 0);
    assert.equal(
        await appWorkoutCountFromNoLongerOwnedAccount(client),
        true
    );
});

async function appWorkoutCountFromNoLongerOwnedAccount(client) {
    const response = await client.send("/api/workouts");
    return response.response.status === 200 && response.payload.workouts.length === 0;
}

test("login restores the server session and profile updates validate fields", async (t) => {
    const { baseUrl } = await withServer(t);
    const owner = new ApiClient(baseUrl);
    await owner.signup("login@example.test");
    await owner.send("/api/auth/logout", { method: "POST" });

    const login = await owner.send("/api/auth/login", {
        method: "POST",
        body: { email: "login@example.test", password: "Valid-pass-123", remember: true }
    });
    assert.equal(login.response.status, 200);
    assert.match(login.response.headers.get("set-cookie"), /Max-Age=604800/i);
    await owner.send("/api/auth/logout", { method: "POST" });
    const sessionLogin = await owner.send("/api/auth/login", {
        method: "POST",
        body: { email: "login@example.test", password: "Valid-pass-123", remember: false }
    });
    assert.equal(sessionLogin.response.status, 200);
    assert.doesNotMatch(sessionLogin.response.headers.get("set-cookie"), /Max-Age=/i);
    const profile = await owner.send("/api/auth/profile", {
        method: "PATCH",
        body: { name: "Updated Name" }
    });
    assert.equal(profile.payload.user.name, "Updated Name");
    const badProfile = await owner.send("/api/auth/profile", {
        method: "PATCH",
        body: { name: "x" }
    });
    assert.equal(badProfile.response.status, 400);
});

test("foreign origins cannot make state-changing requests", async (t) => {
    const { client } = await withServer(t);
    const response = await client.send("/api/workouts", {
        method: "POST",
        origin: "https://attacker.example",
        body: sampleWorkout()
    });
    assert.equal(response.response.status, 403);
    assert.equal(response.payload.error.code, "ORIGIN_DENIED");
});

test("Google credentials are delegated to server verification and static paths are restricted", async (t) => {
    const { client } = await withServer(t, {
        googleVerifier: async (credential) => {
            assert.equal(credential, "verified-by-test");
            return {
                iss: "https://accounts.google.com",
                aud: "test-client",
                exp: String(Date.now() / 1000 + 60),
                email_verified: "true",
                email: "google@example.test",
                name: "Google User"
            };
        }
    });
    const google = await client.send("/api/auth/google", {
        method: "POST",
        body: { credential: "verified-by-test" }
    });
    assert.equal(google.response.status, 200);
    assert.equal(google.payload.user.email, "google@example.test");

    const homepage = await client.send("/");
    assert.equal(homepage.response.status, 200);
    assert.match(homepage.response.headers.get("content-type"), /text\/html/i);
    const source = await client.send("/server/database.cjs");
    assert.equal(source.response.status, 404);
});
