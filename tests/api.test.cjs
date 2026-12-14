"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createApp } = require("../server/app.cjs");
const { migrateDiet, migratePlanner, migrateGenerationRateLimit, migrateWorkoutIdempotency } = require("../server/database.cjs");
const { AiProviderError, createOpenAiProvider } = require("../server/ai-provider.cjs");

class ApiClient {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
        this.cookie = "";
    }

    async send(route, options = {}) {
        const headers = {};
        if (this.cookie) headers.cookie = this.cookie;
        if (options.body !== undefined) headers["content-type"] = "application/json";
        Object.assign(headers, options.headers || {});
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
        googleVerifier: options.googleVerifier,
        exercisePlanProvider: options.exercisePlanProvider,
        dietPlanProvider: options.dietPlanProvider,
        generationNow: options.generationNow,
        frontendOrigin: options.frontendOrigin
    });
    if (options.planner) {
        migratePlanner(app.db);
        migrateDiet(app.db);
        migrateGenerationRateLimit(app.db);
        migrateWorkoutIdempotency(app.db);
    }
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

function sampleFitnessProfile(extra = {}) {
    return {
        fitnessGoal: "general-fitness",
        experienceLevel: "beginner",
        equipment: ["bodyweight", "dumbbells"],
        workoutDays: 3,
        durationMinutes: 45,
        preferredExerciseIds: ["squat", "dumbbell-row"],
        avoidedExerciseIds: ["burpee"],
        equipmentCustom: "bench",
        setting: "home",
        ...extra
    };
}

function samplePlanDays() {
    return Array.from({ length: 7 }, (_, dayOfWeek) => {
        const isRestDay = [0, 4, 6].includes(dayOfWeek);
        return {
            dayOfWeek,
            isRestDay,
            title: isRestDay ? "Rest" : `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dayOfWeek]} session`,
            sortOrder: dayOfWeek,
            exercises: isRestDay ? [] : [{
                exerciseId: "squat",
                sortOrder: 0,
                sets: 3,
                reps: 8,
                restSeconds: 60,
                notes: "Controlled reps"
            }]
        };
    });
}

function samplePlan(extra = {}) {
    return {
        name: "Weekly strength plan",
        fitnessGoal: "strength",
        experienceLevel: "beginner",
        status: "draft",
        notes: "Start light",
        days: samplePlanDays(),
        ...extra
    };
}

function sampleGeneratedPlan(extra = {}) {
    const exercisesByDay = {
        1: [{ exerciseId: "dumbbell-floor-press", sortOrder: 0, sets: 3, reps: 10, durationSeconds: null, restSeconds: 60, notes: "Keep the wrists stacked over the elbows." }],
        3: [{ exerciseId: "goblet-squat", sortOrder: 0, sets: 3, reps: 10, durationSeconds: null, restSeconds: 60, notes: "Keep the load close and move with control." }],
        5: [{ exerciseId: "dumbbell-row", sortOrder: 0, sets: 3, reps: 10, durationSeconds: null, restSeconds: 60, notes: "Pull toward the hip without twisting." }]
    };
    const days = Array.from({ length: 7 }, (_, dayOfWeek) => {
        const exercises = exercisesByDay[dayOfWeek] || [];
        return {
            dayOfWeek,
            isRestDay: exercises.length === 0,
            title: exercises.length ? ["", "Upper body press", "", "Lower body", "", "Upper body pull", ""][dayOfWeek] : "Rest and recover",
            sortOrder: dayOfWeek,
            exercises
        };
    });
    return {
        name: "Balanced strength week",
        notes: "Alternates upper and lower body sessions with recovery days between workouts.",
        days,
        ...extra
    };
}

function sampleDietPlan(extra = {}) {
    const food = (foodName, servingSize, calories, proteinG, carbohydratesG, fatG, allergens = []) =>
        ({ foodName, servingSize, calories, proteinG, carbohydratesG, fatG, allergens });
    return {
        meals: [
            { mealType: "breakfast", foods: [food("Vegetable poha", "1 medium bowl (250 g)", 350, 8, 60, 8)] },
            { mealType: "lunch", foods: [
                food("Roti", "2 medium pieces (80 g)", 240, 8, 44, 4, ["wheat", "gluten"]),
                food("Moong dal", "1 bowl (200 g)", 240, 14, 35, 5)
            ] },
            { mealType: "evening-snack", foods: [
                food("Banana", "1 medium fruit (120 g)", 105, 1, 27, 0),
                food("Roasted chana", "1 small bowl (40 g)", 180, 10, 30, 3)
            ] },
            { mealType: "dinner", foods: [
                food("Cooked rice", "1 bowl (180 g)", 250, 5, 53, 2),
                food("Rajma", "1 bowl (200 g)", 320, 18, 45, 8)
            ] }
        ],
        ...extra
    };
}

async function createPlan(client, body = samplePlan()) {
    return client.send("/api/plans", { method: "POST", body });
}

test("fitness profile API requires an account and creates, reads, and updates the current user's profile", async (t) => {
    const { client } = await withServer(t, { planner: true });
    const unauthenticatedGet = await client.send("/api/planner/profile");
    assert.equal(unauthenticatedGet.response.status, 401);
    assert.equal(unauthenticatedGet.payload.error.code, "AUTH_REQUIRED");
    const unauthenticatedPatch = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: sampleFitnessProfile()
    });
    assert.equal(unauthenticatedPatch.response.status, 401);

    await client.send("/api/workouts"); // Establish the app's guest session cookie.
    const guestGet = await client.send("/api/planner/profile");
    assert.equal(guestGet.response.status, 401);
    const guestPatch = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: sampleFitnessProfile()
    });
    assert.equal(guestPatch.response.status, 401);

    const signup = await client.signup("planner-profile@example.test");
    const empty = await client.send("/api/planner/profile");
    assert.equal(empty.response.status, 200);
    assert.equal(empty.payload.profile, null);

    const created = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: sampleFitnessProfile()
    });
    assert.equal(created.response.status, 200);
    assert.equal(created.payload.profile.userId, signup.payload.user.id);
    assert.equal(created.payload.profile.fitnessGoal, "general-fitness");
    assert.deepEqual(created.payload.profile.equipment, ["bodyweight", "dumbbells"]);
    assert.deepEqual(created.payload.profile.preferredExerciseIds, ["squat", "dumbbell-row"]);
    assert.deepEqual(created.payload.profile.avoidedExerciseIds, ["burpee"]);

    const read = await client.send("/api/planner/profile");
    assert.deepEqual(read.payload.profile, created.payload.profile);

    const updated = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: { fitnessGoal: "fat-loss", setting: "gym" }
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.payload.profile.fitnessGoal, "fat-loss");
    assert.equal(updated.payload.profile.setting, "gym");
    assert.equal(updated.payload.profile.experienceLevel, "beginner");
    assert.deepEqual(updated.payload.profile.equipment, ["bodyweight", "dumbbells"]);

    const clearedPreferences = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: { preferredExerciseIds: [], avoidedExerciseIds: [] }
    });
    assert.equal(clearedPreferences.response.status, 200);
    assert.deepEqual(clearedPreferences.payload.profile.preferredExerciseIds, []);
    assert.deepEqual(clearedPreferences.payload.profile.avoidedExerciseIds, []);
});

test("fitness profile API rejects invalid fields and exercise IDs without changing saved values", async (t) => {
    const { client } = await withServer(t, { planner: true });
    await client.signup("planner-validation@example.test");
    const original = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: sampleFitnessProfile()
    });
    assert.equal(original.response.status, 200);

    const invalidUpdates = [
        { fitnessGoal: "bodybuilding-only" },
        { fitnessGoal: null },
        { experienceLevel: "expert" },
        { experienceLevel: null },
        { equipment: ["treadmill"] },
        { equipment: ["dumbbells", "dumbbells"] },
        { equipment: null },
        { equipmentCustom: "x".repeat(81) },
        { equipmentCustom: null },
        { workoutDays: 7 },
        { workoutDays: 3.5 },
        { workoutDays: null },
        { durationMinutes: 25 },
        { durationMinutes: null },
        { preferredExerciseIds: ["unknown-exercise"] },
        { preferredExerciseIds: null },
        { avoidedExerciseIds: ["unknown-exercise"] },
        { avoidedExerciseIds: null },
        { preferredExerciseIds: ["squat"], avoidedExerciseIds: ["squat"] },
        { setting: "office" },
        { setting: null },
        { age: 20 },
        { height: 170 },
        { weight: 70 },
        { medicalLimitations: "none" },
        { user_id: "another-user" }
    ];
    for (const body of invalidUpdates) {
        const response = await client.send("/api/planner/profile", { method: "PATCH", body });
        assert.equal(response.response.status, 400, `expected rejection for ${Object.keys(body).join(", ")}`);
        assert.equal(response.payload.error.code, "VALIDATION_ERROR");
    }
    const after = await client.send("/api/planner/profile");
    assert.deepEqual(after.payload.profile, original.payload.profile);
});

test("fitness profile API cannot read or update another account's profile", async (t) => {
    const { baseUrl } = await withServer(t, { planner: true });
    const first = new ApiClient(baseUrl);
    const firstSignup = await first.signup("planner-owner-one@example.test");
    const saved = await first.send("/api/planner/profile", {
        method: "PATCH",
        body: sampleFitnessProfile()
    });
    assert.equal(saved.response.status, 200);

    const second = new ApiClient(baseUrl);
    await second.signup("planner-owner-two@example.test");
    const secondProfile = await second.send("/api/planner/profile");
    assert.equal(secondProfile.payload.profile, null);
    const attemptedChange = await second.send("/api/planner/profile", {
        method: "PATCH",
        body: { user_id: firstSignup.payload.user.id, fitnessGoal: "fat-loss" }
    });
    assert.equal(attemptedChange.response.status, 400);

    const firstProfile = await first.send("/api/planner/profile");
    assert.deepEqual(firstProfile.payload.profile, saved.payload.profile);
});

test("AI plan generation uses the authenticated profile and returns a validated unsaved preview", async (t) => {
    let providerRequest;
    const provider = {
        provider: "openai",
        model: "test-model",
        async generateStructuredOutput(request) {
            providerRequest = request;
            return sampleGeneratedPlan();
        }
    };
    const { app, client } = await withServer(t, { planner: true, exercisePlanProvider: provider });
    await client.signup("ai-plan-preview@example.test");
    const savedProfile = await client.send("/api/planner/profile", {
        method: "PATCH",
        body: sampleFitnessProfile({ fitnessGoal: "strength", preferredExerciseIds: ["dumbbell-row"] })
    });
    assert.equal(savedProfile.response.status, 200);
    const beforePlanCount = app.db.prepare("SELECT COUNT(*) AS count FROM exercise_plans").get().count;
    const response = await client.send("/api/plans/generate", {
        method: "POST", body: { startDate: "2026-12-13" }
    });

    assert.equal(response.response.status, 200);
    assert.deepEqual(response.payload.generation, { source: "ai", provider: "openai", model: "test-model" });
    const preview = response.payload.preview;
    assert.deepEqual(Object.keys(preview).sort(), ["days", "experienceLevel", "fitnessGoal", "name", "notes", "startDate", "status"].sort());
    assert.equal(preview.fitnessGoal, "strength");
    assert.equal(preview.experienceLevel, "beginner");
    assert.equal(preview.status, "draft");
    assert.equal(preview.startDate, "2026-12-13");
    assert.equal(preview.days.length, 7);
    assert.equal(preview.days.filter((day) => !day.isRestDay).length, 3);
    assert.ok(preview.days.flatMap((day) => day.exercises).every((exercise) => exercise.notes.length > 0));
    assert.equal(providerRequest.schemaName, "formfit_weekly_exercise_plan");
    const exerciseIdEnum = providerRequest.schema.properties.days.items.properties.exercises.items.properties.exerciseId.enum;
    assert.ok(exerciseIdEnum.includes("dumbbell-row"));
    assert.ok(!exerciseIdEnum.includes("burpee"));
    assert.deepEqual(providerRequest.input.profile, {
        fitnessGoal: "strength",
        experienceLevel: "beginner",
        equipment: ["bodyweight", "dumbbells"],
        setting: "home",
        workoutDays: 3,
        durationMinutes: 45,
        preferredExerciseIds: ["dumbbell-row"],
        avoidedExerciseIds: ["burpee"]
    });
    assert.equal(Object.hasOwn(providerRequest.input.profile, "userId"), false);
    assert.equal(Object.hasOwn(providerRequest.input.profile, "equipmentCustom"), false);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_plans").get().count, beforePlanCount);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM planned_workout_days").get().count, 0);
});

test("a validated generated exercise preview can be approved and saved through the weekly plan API", async (t) => {
    const provider = { async generateStructuredOutput() { return sampleGeneratedPlan(); } };
    const { client } = await withServer(t, { planner: true, exercisePlanProvider: provider });
    await client.signup("generated-plan-save@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });

    const generated = await client.send("/api/plans/generate", {
        method: "POST", body: { startDate: "2026-12-13" }
    });
    assert.equal(generated.response.status, 200);
    assert.equal(generated.payload.preview.days.length, 7);

    const saved = await client.send("/api/plans", {
        method: "POST", body: generated.payload.preview
    });
    assert.equal(saved.response.status, 201);
    assert.equal(saved.payload.plan.name, generated.payload.preview.name);
    assert.equal(saved.payload.plan.days.length, 7);
    assert.equal(saved.payload.plan.days.flatMap((day) => day.exercises).length,
        generated.payload.preview.days.flatMap((day) => day.exercises).length);
});

test("AI plan generation requires authentication, a saved profile and a supported request body", async (t) => {
    let calls = 0;
    const provider = { async generateStructuredOutput() { calls += 1; return sampleGeneratedPlan(); } };
    const { app, client } = await withServer(t, { planner: true, exercisePlanProvider: provider });
    const anonymous = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(anonymous.response.status, 401);
    assert.equal(anonymous.payload.error.code, "AUTH_REQUIRED");
    await client.send("/api/workouts");
    const guest = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(guest.response.status, 401);
    await client.signup("ai-plan-no-profile@example.test");
    const missingProfile = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(missingProfile.response.status, 409);
    assert.equal(missingProfile.payload.error.code, "PROFILE_REQUIRED");
    const userIdInjection = await client.send("/api/plans/generate", {
        method: "POST", body: { user_id: "another-user" }
    });
    assert.equal(userIdInjection.response.status, 400);
    assert.equal(userIdInjection.payload.error.code, "VALIDATION_ERROR");
    const invalidDate = await client.send("/api/plans/generate", {
        method: "POST", body: { startDate: "2026-12-14" }
    });
    assert.equal(invalidDate.response.status, 400);
    assert.equal(calls, 0);
});

test("AI-generated plans reject unsupported IDs, prescriptions, structure, duplicates and difficulty", async (t) => {
    let generated = sampleGeneratedPlan();
    let generationTime = Date.now();
    const provider = { async generateStructuredOutput() { return structuredClone(generated); } };
    const { client } = await withServer(t, {
        planner: true,
        exercisePlanProvider: provider,
        generationNow: () => (generationTime += 60 * 60 * 1000)
    });
    await client.signup("ai-plan-invalid-output@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const invalidDrafts = [
        ["unsupported ID", (plan) => { plan.days[1].exercises[0].exerciseId = "invented-movement"; }],
        ["sets", (plan) => { plan.days[1].exercises[0].sets = 21; }],
        ["reps", (plan) => { plan.days[1].exercises[0].reps = 101; }],
        ["duration", (plan) => { plan.days[1].exercises[0] = { ...plan.days[1].exercises[0], exerciseId: "plank", reps: null, durationSeconds: 7201 }; }],
        ["rest-day exercise", (plan) => { plan.days[0].exercises = [structuredClone(plan.days[1].exercises[0])]; }],
        ["workout frequency", (plan) => { plan.days[5] = { ...plan.days[5], isRestDay: true, title: "Rest", exercises: [] }; }],
        ["duplicate exercise", (plan) => { plan.days[3].exercises[0].exerciseId = plan.days[1].exercises[0].exerciseId; }],
        ["difficulty mismatch", (plan) => { plan.days[1].exercises[0].exerciseId = "burpee"; }]
    ];
    for (const [label, mutate] of invalidDrafts) {
        generated = sampleGeneratedPlan();
        mutate(generated);
        const response = await client.send("/api/plans/generate", { method: "POST", body: {} });
        assert.equal(response.response.status, 200, label);
        assert.equal(response.payload.generation.source, "rules", label);
        assert.equal(response.payload.preview.days.length, 7, label);
    }
});

test("AI plan validation rejects equipment mismatch and inadequate adjacent-day recovery", async (t) => {
    let generated = sampleGeneratedPlan();
    const provider = { async generateStructuredOutput() { return structuredClone(generated); } };
    const { app, client } = await withServer(t, { planner: true, exercisePlanProvider: provider });
    await client.signup("ai-plan-equipment-recovery@example.test");
    await client.send("/api/planner/profile", {
        method: "PATCH", body: sampleFitnessProfile({ equipment: ["bodyweight"] })
    });
    const equipmentMismatch = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(equipmentMismatch.response.status, 200);
    assert.equal(equipmentMismatch.payload.generation.source, "rules");

    await client.send("/api/planner/profile", {
        method: "PATCH", body: sampleFitnessProfile({ experienceLevel: "intermediate" })
    });
    generated = sampleGeneratedPlan();
    generated.days[2] = {
        dayOfWeek: 2,
        isRestDay: false,
        title: "Chest accessory session",
        sortOrder: 2,
        exercises: [{ exerciseId: "dumbbell-chest-fly", sortOrder: 0, sets: 3, reps: 12, durationSeconds: null, restSeconds: 45, notes: "Use a comfortable range and keep a soft elbow bend." }]
    };
    generated.days[5] = { ...generated.days[5], isRestDay: true, title: "Rest and recover", exercises: [] };
    generated.days[6] = {
        dayOfWeek: 6,
        isRestDay: false,
        title: "Upper body pull",
        sortOrder: 6,
        exercises: [{ exerciseId: "dumbbell-row", sortOrder: 0, sets: 3, reps: 10, durationSeconds: null, restSeconds: 60, notes: "Pull toward the hip without twisting." }]
    };
    const recoveryMismatch = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(recoveryMismatch.response.status, 200);
    assert.equal(recoveryMismatch.payload.generation.source, "rules");
});

test("AI plan generation falls back for provider failures and malformed output without saving", async (t) => {
    let failure = null;
    let generationTime = Date.now();
    const provider = {
        async generateStructuredOutput() {
            if (failure) throw failure;
            return null;
        }
    };
    const { app, client } = await withServer(t, {
        planner: true,
        exercisePlanProvider: provider,
        generationNow: () => (generationTime += 60 * 60 * 1000)
    });
    await client.signup("ai-plan-provider-errors@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const countBefore = ["user_fitness_profiles", "exercise_plans", "planned_workout_days", "planned_exercises", "exercise_completions"]
        .map((table) => app.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count);
    const malformed = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(malformed.response.status, 200);
    assert.equal(malformed.payload.generation.source, "rules");
    failure = new AiProviderError("AI_PROVIDER_TIMEOUT", "The AI provider took too long to respond.", 504);
    const timeout = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(timeout.response.status, 200);
    assert.equal(timeout.payload.generation.source, "rules");
    for (const [code, message, status] of [
        ["AI_PROVIDER_RATE_LIMITED", "Vendor detail with secret-looking text", 503],
        ["AI_PROVIDER_UNAVAILABLE", "Network request failed", 503],
        ["AI_PROVIDER_INVALID_JSON", "Malformed provider JSON", 502]
    ]) {
        failure = new AiProviderError(code, message, status);
        const fallback = await client.send("/api/plans/generate", { method: "POST", body: {} });
        assert.equal(fallback.response.status, 200);
        assert.equal(fallback.payload.generation.source, "rules");
        assert.equal(JSON.stringify(fallback.payload).includes(message), false);
    }
    failure = new Error("Unexpected provider stack detail");
    const networkFailure = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(networkFailure.response.status, 200);
    assert.equal(networkFailure.payload.generation.source, "rules");
    assert.equal(JSON.stringify(networkFailure.payload).includes("Unexpected provider stack detail"), false);
    assert.deepEqual(
        ["user_fitness_profiles", "exercise_plans", "planned_workout_days", "planned_exercises", "exercise_completions"]
            .map((table) => app.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count),
        countBefore
    );
});

test("plan generation gives a clear error when saved equipment has no compatible exercises", async (t) => {
    let providerCalls = 0;
    const provider = { async generateStructuredOutput() { providerCalls += 1; return sampleGeneratedPlan(); } };
    const { app, client } = await withServer(t, { planner: true, exercisePlanProvider: provider });
    await client.signup("rule-fallback-invalid-profile@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    app.db.prepare("UPDATE user_fitness_profiles SET equipment = ?").run("[]");
    const noExercises = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(noExercises.response.status, 422);
    assert.equal(noExercises.payload.error.code, "NO_COMPATIBLE_EXERCISES");
    assert.equal(providerCalls, 0);
});

test("plan generation falls back without an API key or model and keeps previews unsaved", async (t) => {
    for (const [label, env] of [
        ["missing key", { OPENAI_MODEL: "test-model" }],
        ["missing model", { OPENAI_API_KEY: "test-key" }]
    ]) {
        await t.test(label, async (subtest) => {
            const provider = createOpenAiProvider({ env, fetchImpl: async () => { throw new Error("Must not call network"); } });
            const { app, client } = await withServer(subtest, { planner: true, exercisePlanProvider: provider });
            await client.signup(`rule-fallback-${label.replace(/\s/g, "-")}@example.test`);
            await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
            const tables = ["user_fitness_profiles", "exercise_plans", "planned_workout_days", "planned_exercises", "exercise_completions"];
            const before = tables.map((table) => app.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count);
            const response = await client.send("/api/plans/generate", { method: "POST", body: {} });
            assert.equal(response.response.status, 200);
            assert.equal(response.payload.generation.source, "rules");
            assert.equal(response.payload.generation.provider, null);
            assert.match(response.payload.generation.notice, /FormFit rules/);
            assert.equal(response.payload.preview.days.length, 7);
            assert.deepEqual(tables.map((table) => app.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count), before);
        });
    }
});

test("diet preview uses the saved fitness goal and explicit vegetarian or non-vegetarian choices without saving", async (t) => {
    let generated = sampleDietPlan();
    let providerRequest;
    const provider = {
        provider: "openai",
        model: "test-diet-model",
        async generateStructuredOutput(request) {
            providerRequest = request;
            return structuredClone(generated);
        }
    };
    const { app, client } = await withServer(t, { planner: true, diet: true, dietPlanProvider: provider });
    await client.signup("diet-preview@example.test");
    await client.send("/api/planner/profile", {
        method: "PATCH", body: sampleFitnessProfile({ fitnessGoal: "muscle-gain" })
    });
    const tables = ["user_fitness_profiles", "exercise_plans", "planned_workout_days", "planned_exercises", "exercise_completions", "workouts", "diet_plans"];
    const before = tables.map((table) => app.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count);
    const vegetarian = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(vegetarian.response.status, 200);
    assert.equal(vegetarian.payload.generation.source, "ai");
    assert.equal(vegetarian.payload.generation.model, "test-diet-model");
    assert.equal(vegetarian.payload.preview.fitnessGoal, "muscle-gain");
    assert.equal(vegetarian.payload.preview.dietaryPreference, "vegetarian");
    assert.equal(vegetarian.payload.preview.period, "one-day");
    assert.equal(vegetarian.payload.preview.nutrition.isEstimate, true);
    assert.equal(vegetarian.payload.preview.nutrition.calories, 1685);
    assert.equal(providerRequest.schemaName, "formfit_indian_daily_diet_plan");
    assert.deepEqual(providerRequest.input, {
        fitnessGoal: "muscle-gain",
        dietaryPreference: "vegetarian",
        allergies: [],
        nutritionContext: "No body weight or personal calorie target is available. Estimate nutrients only for listed food servings."
    });
    assert.equal(JSON.stringify(providerRequest).includes(client.cookie), false);

    generated = sampleDietPlan();
    generated.meals[3].foods[1] = {
        foodName: "Chicken curry", servingSize: "1 bowl (180 g)", calories: 320,
        proteinG: 35, carbohydratesG: 8, fatG: 16, allergens: []
    };
    const nonVegetarian = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "non-vegetarian", allergies: [] }
    });
    assert.equal(nonVegetarian.response.status, 200);
    assert.equal(nonVegetarian.payload.preview.dietaryPreference, "non-vegetarian");
    assert.ok(nonVegetarian.payload.preview.meals.flatMap((meal) => meal.foods).some(({ foodName }) => foodName === "Chicken curry"));
    assert.deepEqual(tables.map((table) => app.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count), before);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM diet_plans").get().count, 0);
});

test("diet preview requires an account, saved profile, and explicit dietary information", async (t) => {
    const provider = { async generateStructuredOutput() { return sampleDietPlan(); } };
    const { client } = await withServer(t, { planner: true, dietPlanProvider: provider });
    const anonymous = await client.send("/api/diet/generate", { method: "POST", body: {} });
    assert.equal(anonymous.response.status, 401);
    await client.send("/api/workouts");
    const guest = await client.send("/api/diet/generate", { method: "POST", body: {} });
    assert.equal(guest.response.status, 401);
    await client.signup("diet-no-profile@example.test");
    const missingDiet = await client.send("/api/diet/generate", { method: "POST", body: {} });
    assert.equal(missingDiet.response.status, 400);
    assert.equal(missingDiet.payload.error.code, "DIETARY_PREFERENCES_REQUIRED");
    const missingAllergies = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian" }
    });
    assert.equal(missingAllergies.response.status, 400);
    assert.equal(missingAllergies.payload.error.code, "DIETARY_PREFERENCES_REQUIRED");
    const unsupportedPreference = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "unspecified", allergies: [] }
    });
    assert.equal(unsupportedPreference.response.status, 400);
    assert.equal(unsupportedPreference.payload.error.code, "VALIDATION_ERROR");
    const missingProfile = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(missingProfile.response.status, 409);
    assert.equal(missingProfile.payload.error.code, "PROFILE_REQUIRED");
});

test("diet preview rejects ownership injection and cannot use another user's saved profile", async (t) => {
    const provider = { async generateStructuredOutput() { return sampleDietPlan(); } };
    const { baseUrl } = await withServer(t, { planner: true, dietPlanProvider: provider });
    const owner = new ApiClient(baseUrl);
    await owner.signup("diet-profile-owner@example.test");
    await owner.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const other = new ApiClient(baseUrl);
    await other.signup("diet-profile-other@example.test");
    const injected = await other.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [], user_id: "owner" }
    });
    assert.equal(injected.response.status, 400);
    const isolated = await other.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(isolated.response.status, 409);
    assert.equal(isolated.payload.error.code, "PROFILE_REQUIRED");
});

test("approved diet plans are transactionally saved once and listed only for their owner", async (t) => {
    const provider = { async generateStructuredOutput() { return sampleDietPlan(); } };
    const { app, baseUrl } = await withServer(t, { planner: true, diet: true, dietPlanProvider: provider });
    const owner = new ApiClient(baseUrl);
    await owner.signup("diet-plan-save-owner@example.test");
    await owner.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile({ fitnessGoal: "general-fitness" }) });
    const generated = await owner.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(generated.response.status, 200);

    const saved = await owner.send("/api/diet/plans", {
        method: "POST", body: { approved: true, preview: generated.payload.preview }
    });
    assert.equal(saved.response.status, 201);
    assert.equal(saved.payload.plan.period, "one-day");
    assert.ok(saved.payload.plan.id);
    const storedJson = app.db.prepare("SELECT plan_json FROM diet_plans WHERE id = ?").get(saved.payload.plan.id).plan_json;
    assert.equal(storedJson.includes("dietaryPreference"), false);
    assert.equal(storedJson.includes("allergies"), false);
    assert.equal(storedJson.includes("fitnessGoal"), false);

    const duplicate = await owner.send("/api/diet/plans", {
        method: "POST", body: { approved: true, preview: generated.payload.preview }
    });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.payload.error.code, "DIET_PLAN_DUPLICATE");
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM diet_plans").get().count, 1);

    const listed = await owner.send("/api/diet/plans");
    assert.equal(listed.response.status, 200);
    assert.equal(listed.payload.plans.length, 1);
    assert.equal(listed.payload.plans[0].id, saved.payload.plan.id);

    const other = new ApiClient(baseUrl);
    await other.signup("diet-plan-save-other@example.test");
    const otherList = await other.send("/api/diet/plans");
    assert.equal(otherList.response.status, 200);
    assert.deepEqual(otherList.payload.plans, []);
    const injected = await other.send("/api/diet/plans?user_id=owner");
    assert.equal(injected.response.status, 400);
});

test("diet saving requires explicit approval and revalidates the full submitted plan", async (t) => {
    const provider = { async generateStructuredOutput() { return sampleDietPlan(); } };
    const { app, client } = await withServer(t, { planner: true, diet: true, dietPlanProvider: provider });
    await client.signup("diet-plan-invalid-save@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const generated = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    const validPreview = generated.payload.preview;
    for (const body of [
        { approved: false, preview: validPreview },
        { approved: true, preview: { ...validPreview, meals: validPreview.meals.slice(1) } },
        { approved: true, preview: { ...validPreview, meals: validPreview.meals.map((meal) => ({
            ...meal,
            foods: meal.foods.map((food) => food.foodName === "Moong dal"
                ? { ...food, foodName: "Paneer" }
                : food)
        })) } },
        { approved: true, preview: { ...validPreview, nutrition: { ...validPreview.nutrition, calories: 1 } } },
        { approved: true, preview: { ...validPreview, allergies: ["unsupported-allergen"] } }
    ]) {
        const rejected = await client.send("/api/diet/plans", { method: "POST", body });
        assert.equal(rejected.response.status, 400);
    }
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM diet_plans").get().count, 0);
});

test("failed diet save rolls back transaction side effects and leaves history empty", async (t) => {
    const provider = { async generateStructuredOutput() { return sampleDietPlan(); } };
    const { app, client } = await withServer(t, { planner: true, diet: true, dietPlanProvider: provider });
    await client.signup("diet-plan-save-rollback@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const generated = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    app.db.exec(`CREATE TRIGGER reject_test_diet_insert BEFORE INSERT ON diet_plans BEGIN
        UPDATE users SET name = 'trigger side effect' WHERE id = NEW.user_id;
        SELECT RAISE(ABORT, 'forced isolated diet save failure');
    END;`);
    t.mock.method(console, "error", () => {});
    const failed = await client.send("/api/diet/plans", {
        method: "POST", body: { approved: true, preview: generated.payload.preview }
    });
    assert.equal(failed.response.status, 500);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM diet_plans").get().count, 0);
    assert.notEqual(app.db.prepare("SELECT name FROM users WHERE email = ?").get("diet-plan-save-rollback@example.test").name, "trigger side effect");
});

test("diet preview falls back when AI meals conflict with preferences, allergies, or nutrition rules", async (t) => {
    let generated = sampleDietPlan();
    const provider = { async generateStructuredOutput() { return structuredClone(generated); } };
    const { client } = await withServer(t, { planner: true, dietPlanProvider: provider });
    await client.signup("diet-invalid-output@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    generated.meals[3].foods[1] = {
        foodName: "Paneer curry", servingSize: "1 bowl (180 g)", calories: 320,
        proteinG: 18, carbohydratesG: 30, fatG: 15, allergens: ["milk"]
    };
    const allergyConflict = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: ["milk"] }
    });
    assert.equal(allergyConflict.response.status, 200);
    assert.equal(allergyConflict.payload.generation.source, "rules");

    generated = sampleDietPlan();
    generated.meals[3].foods[1] = {
        foodName: "Paneer curry", servingSize: "1 bowl (180 g)", calories: 320,
        proteinG: 18, carbohydratesG: 30, fatG: 15, allergens: ["milk"]
    };
    const vegetarianContradiction = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegan", allergies: [] }
    });
    assert.equal(vegetarianContradiction.response.status, 200);
    assert.equal(vegetarianContradiction.payload.generation.source, "rules");

    generated = sampleDietPlan();
    generated.meals[0].foods[0].servingSize = "";
    const invalidServing = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(invalidServing.response.status, 200);
    assert.equal(invalidServing.payload.generation.source, "rules");

    generated = sampleDietPlan();
    generated.meals[0].foods[0].calories = 9000;
    const invalidNutrition = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(invalidNutrition.response.status, 200);
    assert.equal(invalidNutrition.payload.generation.source, "rules");
});

test("diet provider timeout, provider errors, and malformed JSON return safe rules previews", async (t) => {
    let failure = new AiProviderError("AI_PROVIDER_TIMEOUT", "private timeout details", 504);
    const provider = { async generateStructuredOutput() { if (failure) throw failure; return sampleDietPlan(); } };
    const { client } = await withServer(t, { planner: true, dietPlanProvider: provider });
    await client.signup("diet-provider-errors@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const body = { dietaryPreference: "vegetarian", allergies: [] };
    const timeout = await client.send("/api/diet/generate", { method: "POST", body });
    assert.equal(timeout.response.status, 200);
    assert.equal(timeout.payload.generation.source, "rules");
    assert.equal(JSON.stringify(timeout.payload).includes("private timeout details"), false);
    failure = new AiProviderError("AI_PROVIDER_RATE_LIMITED", "private vendor response", 503);
    const providerError = await client.send("/api/diet/generate", { method: "POST", body });
    assert.equal(providerError.response.status, 200);
    assert.equal(providerError.payload.generation.source, "rules");
    assert.equal(JSON.stringify(providerError.payload).includes("private vendor response"), false);
    failure = new AiProviderError("AI_PROVIDER_INVALID_JSON", "malformed JSON", 502);
    const invalidJson = await client.send("/api/diet/generate", { method: "POST", body });
    assert.equal(invalidJson.response.status, 200);
    assert.equal(invalidJson.payload.generation.source, "rules");
    assert.equal(JSON.stringify(invalidJson.payload).includes("malformed JSON"), false);
    failure = new Error("network stack details");
    const network = await client.send("/api/diet/generate", { method: "POST", body });
    assert.equal(network.response.status, 200);
    assert.equal(network.payload.generation.source, "rules");
    assert.equal(JSON.stringify(network.payload).includes("network stack details"), false);
});

test("diet generation falls back without provider configuration and does not contact OpenAI", async (t) => {
    let networkCalls = 0;
    const provider = createOpenAiProvider({ env: {}, fetchImpl: async () => { networkCalls += 1; } });
    const { client } = await withServer(t, { planner: true, dietPlanProvider: provider });
    await client.signup("diet-provider-unconfigured@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const response = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(response.response.status, 200);
    assert.equal(response.payload.generation.source, "rules");
    assert.equal(networkCalls, 0);
});

test("AI plan generation blocks a concurrent duplicate request for the same user", async (t) => {
    let signalStarted;
    const started = new Promise((resolve) => { signalStarted = resolve; });
    let finishGeneration;
    const provider = {
        async generateStructuredOutput() {
            signalStarted();
            return new Promise((resolve) => { finishGeneration = resolve; });
        }
    };
    const { app, client } = await withServer(t, { planner: true, exercisePlanProvider: provider });
    await client.signup("ai-plan-duplicate@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const firstRequest = client.send("/api/plans/generate", { method: "POST", body: {} });
    await started;
    const duplicate = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.payload.error.code, "GENERATION_IN_PROGRESS");
    const userId = app.db.prepare("SELECT id FROM users WHERE email = ?").get("ai-plan-duplicate@example.test").id;
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM ai_generation_attempts WHERE user_id = ?").get(userId).count, 1);
    finishGeneration(sampleGeneratedPlan());
    const first = await firstRequest;
    assert.equal(first.response.status, 200);
});

test("exercise and diet generation share five persistent attempts and report retry time", async (t) => {
    let exerciseCalls = 0;
    let dietCalls = 0;
    const exerciseProvider = { async generateStructuredOutput() {
        exerciseCalls += 1;
        if (exerciseCalls === 1) return sampleGeneratedPlan();
        throw new Error("provider unavailable");
    } };
    const dietProvider = { async generateStructuredOutput() { dietCalls += 1; throw new Error("provider unavailable"); } };
    const { app, client } = await withServer(t, {
        planner: true,
        diet: true,
        generationRateLimit: true,
        exercisePlanProvider: exerciseProvider,
        dietPlanProvider: dietProvider
    });
    await client.signup("shared-generation-rate-limit@example.test");
    const missingProfile = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(missingProfile.response.status, 409);
    assert.equal(missingProfile.payload.error.code, "PROFILE_REQUIRED");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const invalidRequest = await client.send("/api/plans/generate", { method: "POST", body: { unexpected: true } });
    assert.equal(invalidRequest.response.status, 400);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM ai_generation_attempts").get().count, 0);

    for (let index = 0; index < 3; index += 1) {
        const response = await client.send("/api/plans/generate", { method: "POST", body: {} });
        assert.equal(response.response.status, 200);
        assert.equal(response.payload.generation.source, index === 0 ? "ai" : "rules");
    }
    for (let index = 0; index < 2; index += 1) {
        const response = await client.send("/api/diet/generate", {
            method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
        });
        assert.equal(response.response.status, 200);
        assert.equal(response.payload.generation.source, "rules");
    }

    const blocked = await client.send("/api/plans/generate", { method: "POST", body: {} });
    assert.equal(blocked.response.status, 429);
    assert.equal(blocked.payload.error.code, "GENERATION_RATE_LIMITED");
    assert.ok(blocked.payload.error.retryAfterSeconds > 0);
    assert.equal(Number(blocked.response.headers.get("retry-after")), blocked.payload.error.retryAfterSeconds);
    const alsoBlocked = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(alsoBlocked.response.status, 429);
    assert.equal(exerciseCalls, 3);
    assert.equal(dietCalls, 2);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM ai_generation_attempts WHERE user_id = ?")
        .get(app.db.prepare("SELECT id FROM users WHERE email = ?").get("shared-generation-rate-limit@example.test").id).count, 5);

    const other = new ApiClient(client.baseUrl);
    await other.signup("separate-generation-rate-limit@example.test");
    await other.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    const separateUser = await other.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(separateUser.response.status, 200);
    assert.equal(separateUser.payload.generation.source, "rules");
});

test("exercise and diet generation fail closed when migration v5 is unavailable", async (t) => {
    t.mock.method(console, "error", () => {});
    let providerCalls = 0;
    const provider = { async generateStructuredOutput() {
        providerCalls += 1;
        return sampleGeneratedPlan();
    } };
    const { app, client } = await withServer(t, {
        planner: true,
        diet: true,
        exercisePlanProvider: provider,
        dietPlanProvider: provider
    });
    await client.signup("missing-v5-rate-table@example.test");
    await client.send("/api/planner/profile", { method: "PATCH", body: sampleFitnessProfile() });
    app.db.exec("DROP TABLE ai_generation_attempts");

    const exercise = await client.send("/api/plans/generate", { method: "POST", body: {} });
    const diet = await client.send("/api/diet/generate", {
        method: "POST", body: { dietaryPreference: "vegetarian", allergies: [] }
    });
    assert.equal(exercise.response.status, 500);
    assert.equal(diet.response.status, 500);
    assert.equal(providerCalls, 0, "the AI provider must not run when quota storage is unavailable");
});

test("weekly plan API rejects anonymous and guest sessions", async (t) => {
    const { client } = await withServer(t, { planner: true });
    for (const method of ["GET", "POST"]) {
        const response = await client.send("/api/plans", {
            method,
            ...(method === "POST" ? { body: samplePlan() } : {})
        });
        assert.equal(response.response.status, 401);
        assert.equal(response.payload.error.code, "AUTH_REQUIRED");
    }
    for (const method of ["GET", "PATCH"]) {
        const response = await client.send("/api/plans/not-a-plan", {
            method,
            ...(method === "PATCH" ? { body: { notes: "not allowed" } } : {})
        });
        assert.equal(response.response.status, 401);
        assert.equal(response.payload.error.code, "AUTH_REQUIRED");
    }

    await client.send("/api/workouts"); // Establish a guest session.
    const guestList = await client.send("/api/plans");
    assert.equal(guestList.response.status, 401);
    const guestCreate = await createPlan(client);
    assert.equal(guestCreate.response.status, 401);
    for (const method of ["GET", "PATCH"]) {
        const response = await client.send("/api/plans/not-a-plan", {
            method,
            ...(method === "PATCH" ? { body: { notes: "not allowed" } } : {})
        });
        assert.equal(response.response.status, 401);
    }
});

test("weekly plan API creates and reads a complete seven-day plan", async (t) => {
    const { client } = await withServer(t, { planner: true });
    const signup = await client.signup("weekly-plan-owner@example.test");
    const days = samplePlanDays().map((day) => day.dayOfWeek === 1 ? {
        ...day,
        // Deliberately send a different array order; the stored sort_order is authoritative.
        exercises: [
            { exerciseId: "squat", sortOrder: 1, sets: 3, reps: 8, restSeconds: 60 },
            { exerciseId: "dumbbell-row", sortOrder: 0, sets: 3, reps: 10, restSeconds: 60 }
        ]
    } : day);
    const created = await createPlan(client, samplePlan({ days }));
    assert.equal(created.response.status, 201);
    const plan = created.payload.plan;
    assert.equal(plan.userId, signup.payload.user.id);
    assert.equal(plan.creationMethod, "manual");
    assert.equal(plan.days.length, 7);
    assert.deepEqual(plan.days.map(({ dayOfWeek }) => dayOfWeek), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(plan.days[0].isRestDay, true);
    assert.deepEqual(plan.days[0].exercises, []);
    assert.deepEqual(plan.days[1].exercises.map(({ exerciseId }) => exerciseId), ["dumbbell-row", "squat"]);

    const detail = await client.send(`/api/plans/${encodeURIComponent(plan.id)}`);
    assert.equal(detail.response.status, 200);
    const expectedDetail = structuredClone(plan);
    for (const day of expectedDetail.days) {
        for (const exercise of day.exercises) exercise.completion = null;
    }
    assert.deepEqual(detail.payload.plan, expectedDetail);
    const list = await client.send("/api/plans");
    assert.equal(list.response.status, 200);
    assert.equal(list.payload.plans.length, 1);
    assert.equal(list.payload.plans[0].id, plan.id);
    const filtered = await client.send("/api/plans?status=draft");
    assert.equal(filtered.response.status, 200);
    assert.equal(filtered.payload.plans.length, 1);
    const noMatches = await client.send("/api/plans?status=archived");
    assert.deepEqual(noMatches.payload.plans, []);
    const badFilter = await client.send("/api/plans?status=unknown");
    assert.equal(badFilter.response.status, 400);
});

test("weekly plan API validates weekdays, rest days, exercise IDs, and prescription values", async (t) => {
    const { client } = await withServer(t, { planner: true });
    await client.signup("weekly-plan-validation@example.test");
    const invalidPlans = [
        ["six weekdays", samplePlan({ days: samplePlanDays().slice(0, 6) })],
        ["a missing weekday", samplePlan({ days: samplePlanDays().map((day, index) => ({ ...day, dayOfWeek: index === 6 ? 5 : day.dayOfWeek })) })],
        ["a duplicate weekday", samplePlan({ days: samplePlanDays().map((day, index) => ({ ...day, dayOfWeek: index === 6 ? 0 : day.dayOfWeek })) })],
        ["a rest day with an exercise", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 0
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 3, reps: 8 }] } : day) })],
        ["a workout day without exercises", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [] } : day) })],
        ["an invalid exercise ID", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "not-in-library", sets: 3, reps: 8 }] } : day) })],
        ["zero sets", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 0, reps: 8 }] } : day) })],
        ["too many sets", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 21, reps: 8 }] } : day) })],
        ["zero reps", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 3, reps: 0 }] } : day) })],
        ["too many reps", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 3, reps: 101 }] } : day) })],
        ["zero duration", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "plank", sets: 3, durationSeconds: 0 }] } : day) })],
        ["duration over limit", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "plank", sets: 3, durationSeconds: 7201 }] } : day) })],
        ["negative rest", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 3, reps: 8, restSeconds: -1 }] } : day) })],
        ["rest over limit", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, exercises: [{ exerciseId: "squat", sets: 3, reps: 8, restSeconds: 601 }] } : day) })],
        ["unknown plan field", samplePlan({ userId: "attacker" })],
        ["user_id injection", samplePlan({ user_id: "another-user" })],
        ["unknown weekday field", samplePlan({ days: samplePlanDays().map((day) => day.dayOfWeek === 1
            ? { ...day, user_id: "another-user" } : day) })]
    ];

    for (const [label, body] of invalidPlans) {
        const response = await createPlan(client, body);
        assert.equal(response.response.status, 400, `expected rejection for ${label}`);
        assert.equal(response.payload.error.code, "VALIDATION_ERROR", label);
    }
    const list = await client.send("/api/plans");
    assert.deepEqual(list.payload.plans, []);
});

test("weekly plan API scopes plans to their owner", async (t) => {
    const { baseUrl } = await withServer(t, { planner: true });
    const owner = new ApiClient(baseUrl);
    await owner.signup("weekly-plan-first@example.test");
    const created = await createPlan(owner);
    assert.equal(created.response.status, 201);

    const other = new ApiClient(baseUrl);
    await other.signup("weekly-plan-second@example.test");
    const list = await other.send("/api/plans");
    assert.deepEqual(list.payload.plans, []);
    for (const method of ["GET", "PATCH"]) {
        const response = await other.send(`/api/plans/${created.payload.plan.id}`, {
            method,
            ...(method === "PATCH" ? { body: { notes: "unauthorized edit" } } : {})
        });
        assert.equal(response.response.status, 404);
        assert.equal(response.payload.error.code, "NOT_FOUND");
    }
    const original = await owner.send(`/api/plans/${created.payload.plan.id}`);
    assert.equal(original.payload.plan.notes, "Start light");
});

test("plan detail returns only its owner's exact planned-exercise completions and reflects undo", async (t) => {
    const { app, baseUrl } = await withServer(t, { planner: true });
    const owner = new ApiClient(baseUrl);
    await owner.signup("planner-detail-completions@example.test");
    const planA = (await createPlan(owner)).payload.plan;
    const planB = (await createPlan(owner, samplePlan({ name: "Another week" }))).payload.plan;
    const manualExercise = planA.days[1].exercises[0];
    const analyzerExercise = planA.days[2].exercises[0];
    const workout = await owner.createWorkout(sampleWorkout());

    const manualPath = `/api/plans/${planA.id}/exercises/${manualExercise.id}/completion`;
    const analyzerPath = `/api/plans/${planA.id}/exercises/${analyzerExercise.id}/completion`;
    const manual = await owner.send(manualPath, { method: "POST", body: { source: "manual" } });
    const analyzer = await owner.send(analyzerPath, {
        method: "POST",
        body: { source: "analyzer", workout_id: workout.payload.workout.id }
    });
    assert.equal(manual.response.status, 201);
    assert.equal(analyzer.response.status, 201);

    const detail = await owner.send(`/api/plans/${planA.id}`);
    assert.equal(detail.response.status, 200);
    const exercisesA = detail.payload.plan.days.flatMap((day) => day.exercises);
    assert.deepEqual(exercisesA.find(({ id }) => id === manualExercise.id).completion, {
        id: manual.payload.completion.id,
        source: "manual",
        workoutId: null,
        completedAt: manual.payload.completion.completedAt
    });
    assert.deepEqual(exercisesA.find(({ id }) => id === analyzerExercise.id).completion, {
        id: analyzer.payload.completion.id,
        source: "analyzer",
        workoutId: workout.payload.workout.id,
        completedAt: analyzer.payload.completion.completedAt
    });
    const otherExerciseA = exercisesA.find(({ id }) => id !== manualExercise.id && id !== analyzerExercise.id);
    assert.equal(otherExerciseA.completion, null);

    const detailB = await owner.send(`/api/plans/${planB.id}`);
    assert.equal(detailB.response.status, 200);
    assert.ok(detailB.payload.plan.days.flatMap((day) => day.exercises).every(({ completion }) => completion === null));

    const otherUser = new ApiClient(baseUrl);
    await otherUser.signup("planner-detail-completions-other@example.test");
    const otherPlan = (await createPlan(otherUser)).payload.plan;
    const otherDetail = await otherUser.send(`/api/plans/${otherPlan.id}`);
    assert.equal(otherDetail.response.status, 200);
    assert.ok(otherDetail.payload.plan.days.flatMap((day) => day.exercises).every(({ completion }) => completion === null));
    const foreignDetail = await otherUser.send(`/api/plans/${planA.id}`);
    assert.equal(foreignDetail.response.status, 404);
    assert.equal(foreignDetail.payload.error.code, "NOT_FOUND");

    const undone = await owner.send(manualPath, { method: "DELETE" });
    assert.equal(undone.response.status, 200);
    const afterUndo = await owner.send(`/api/plans/${planA.id}`);
    assert.equal(afterUndo.payload.plan.days.flatMap((day) => day.exercises)
        .find(({ id }) => id === manualExercise.id).completion, null);
    assert.equal(afterUndo.payload.plan.days.flatMap((day) => day.exercises)
        .find(({ id }) => id === analyzerExercise.id).completion.source, "analyzer");
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 1);
});

test("weekly plan PATCH preserves omitted fields and replaces a validated week atomically", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("weekly-plan-update@example.test");
    const created = await createPlan(client);
    const id = created.payload.plan.id;

    const partial = await client.send(`/api/plans/${id}`, { method: "PATCH", body: { notes: "Updated notes" } });
    assert.equal(partial.response.status, 200);
    assert.equal(partial.payload.plan.notes, "Updated notes");
    assert.equal(partial.payload.plan.name, "Weekly strength plan");
    assert.equal(partial.payload.plan.fitnessGoal, "strength");
    assert.deepEqual(partial.payload.plan.days, created.payload.plan.days);

    const invalidPatch = await client.send(`/api/plans/${id}`, {
        method: "PATCH",
        body: { name: "Must not persist", days: samplePlanDays().slice(0, 6) }
    });
    assert.equal(invalidPatch.response.status, 400);
    const afterInvalidPatch = await client.send(`/api/plans/${id}`);
    assert.equal(afterInvalidPatch.payload.plan.name, "Weekly strength plan");
    assert.equal(afterInvalidPatch.payload.plan.notes, "Updated notes");
    const expectedReadDays = structuredClone(created.payload.plan.days);
    for (const day of expectedReadDays) {
        for (const exercise of day.exercises) exercise.completion = null;
    }
    assert.deepEqual(afterInvalidPatch.payload.plan.days, expectedReadDays);

    const replacementDays = samplePlanDays().map((day) => day.dayOfWeek === 1
        ? { ...day, exercises: [{ exerciseId: "dead-bug", sets: 2, durationSeconds: 30, restSeconds: 45 }] } : day);
    const replaced = await client.send(`/api/plans/${id}`, {
        method: "PATCH",
        body: { name: "Updated weekly plan", days: replacementDays }
    });
    assert.equal(replaced.response.status, 200);
    assert.equal(replaced.payload.plan.name, "Updated weekly plan");
    assert.equal(replaced.payload.plan.notes, "Updated notes");
    assert.equal(replaced.payload.plan.fitnessGoal, "strength");
    assert.equal(replaced.payload.plan.days[1].exercises[0].exerciseId, "dead-bug");

    app.db.exec(`CREATE TRIGGER reject_test_weekday BEFORE INSERT ON planned_workout_days
        WHEN NEW.day_of_week = 4 BEGIN SELECT RAISE(ABORT, 'forced isolated test failure'); END;`);
    t.mock.method(console, "error", () => {});
    const failed = await client.send(`/api/plans/${id}`, {
        method: "PATCH",
        body: { name: "Must roll back", days: samplePlanDays() }
    });
    assert.equal(failed.response.status, 500);
    const afterFailure = await client.send(`/api/plans/${id}`);
    assert.equal(afterFailure.response.status, 200);
    assert.equal(afterFailure.payload.plan.name, "Updated weekly plan");
    assert.equal(afterFailure.payload.plan.days.length, 7);
    assert.equal(afterFailure.payload.plan.days[1].exercises[0].exerciseId, "dead-bug");
});

test("weekly plan edits preserve completions and return a conflict before replacing completed exercises", async (t) => {
    const { client } = await withServer(t, { planner: true });
    await client.signup("weekly-plan-completed-edit@example.test");
    const plan = (await createPlan(client)).payload.plan;
    const completedExercise = plan.days[1].exercises[0];
    const completionPath = `/api/plans/${plan.id}/exercises/${completedExercise.id}/completion`;
    const completion = await client.send(completionPath, { method: "POST", body: { source: "manual" } });
    assert.equal(completion.response.status, 201);

    const metadataEdit = await client.send(`/api/plans/${plan.id}`, {
        method: "PATCH",
        body: { notes: "A note update", days: samplePlanDays() }
    });
    assert.equal(metadataEdit.response.status, 200);
    assert.equal(metadataEdit.payload.plan.notes, "A note update");
    const afterMetadataEdit = await client.send(`/api/plans/${plan.id}`);
    const stillCompleted = afterMetadataEdit.payload.plan.days.flatMap((day) => day.exercises)
        .find(({ id }) => id === completedExercise.id);
    assert.deepEqual(stillCompleted.completion, {
        id: completion.payload.completion.id,
        source: "manual",
        workoutId: null,
        completedAt: completion.payload.completion.completedAt
    });

    const changedDays = samplePlanDays().map((day) => day.dayOfWeek === 1
        ? { ...day, exercises: [{ exerciseId: "dead-bug", sets: 2, durationSeconds: 30, restSeconds: 45 }] }
        : day);
    const rejectedEdit = await client.send(`/api/plans/${plan.id}`, {
        method: "PATCH",
        body: { name: "Must not persist", days: changedDays }
    });
    assert.equal(rejectedEdit.response.status, 409);
    assert.equal(rejectedEdit.payload.error.code, "PLAN_HAS_COMPLETIONS");
    const afterRejectedEdit = await client.send(`/api/plans/${plan.id}`);
    assert.equal(afterRejectedEdit.payload.plan.name, plan.name);
    assert.equal(afterRejectedEdit.payload.plan.notes, "A note update");
    assert.equal(afterRejectedEdit.payload.plan.days.flatMap((day) => day.exercises)
        .find(({ id }) => id === completedExercise.id).completion.id, completion.payload.completion.id);
});

test("completion API rejects anonymous and guest sessions for both actions", async (t) => {
    const { client } = await withServer(t, { planner: true });
    const path = "/api/plans/plan-id/exercises/exercise-id/completion";
    for (const method of ["POST", "DELETE"]) {
        const response = await client.send(path, {
            method,
            ...(method === "POST" ? { body: { source: "manual" } } : {})
        });
        assert.equal(response.response.status, 401);
        assert.equal(response.payload.error.code, "AUTH_REQUIRED");
    }
    await client.send("/api/workouts"); // Establish a guest session.
    for (const method of ["POST", "DELETE"]) {
        const response = await client.send(path, {
            method,
            ...(method === "POST" ? { body: { source: "manual" } } : {})
        });
        assert.equal(response.response.status, 401);
    }
});

test("completion API supports manual and analyzer completions and prevents duplicates", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("planner-completion-owner@example.test");
    const days = samplePlanDays().map((day) => day.dayOfWeek === 3 ? {
        ...day,
        exercises: [{ exerciseId: "dead-bug", sortOrder: 0, sets: 2, durationSeconds: 30, restSeconds: 45 }]
    } : day);
    const created = await createPlan(client, samplePlan({ days }));
    const plan = created.payload.plan;
    const manualExercise = plan.days[1].exercises[0];
    const manualPath = `/api/plans/${plan.id}/exercises/${manualExercise.id}/completion`;
    const manual = await client.send(manualPath, { method: "POST", body: { source: "manual" } });
    assert.equal(manual.response.status, 201);
    assert.equal(manual.payload.completion.source, "manual");
    assert.equal(manual.payload.completion.userId, plan.userId);
    assert.equal(manual.payload.completion.planId, plan.id);
    assert.equal(manual.payload.completion.plannedExerciseId, manualExercise.id);
    assert.equal(manual.payload.completion.exerciseId, "squat");
    assert.equal(manual.payload.completion.workoutId, null);
    assert.ok(manual.payload.completion.completedAt);

    const duplicate = await client.send(manualPath, { method: "POST", body: { source: "manual" } });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.payload.error.code, "COMPLETION_EXISTS");

    const workout = await client.createWorkout(sampleWorkout());
    assert.equal(workout.response.status, 201);
    const analyzerExercise = plan.days[2].exercises[0];
    const analyzerPath = `/api/plans/${plan.id}/exercises/${analyzerExercise.id}/completion`;
    const analyzer = await client.send(analyzerPath, {
        method: "POST",
        body: { source: "analyzer", workout_id: workout.payload.workout.id }
    });
    assert.equal(analyzer.response.status, 201);
    assert.equal(analyzer.payload.completion.source, "analyzer");
    assert.equal(analyzer.payload.completion.workoutId, workout.payload.workout.id);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM workouts").get().count, 1);

    // Planner-only library exercises can be completed manually without analyzer workout history.
    const manualOnlyExercise = plan.days[3].exercises[0];
    const manualOnly = await client.send(
        `/api/plans/${plan.id}/exercises/${manualOnlyExercise.id}/completion`,
        { method: "POST", body: { source: "manual" } }
    );
    assert.equal(manualOnly.response.status, 201);
    assert.equal(manualOnly.payload.completion.exerciseId, "dead-bug");
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions").get().count, 3);
});

test("concurrent completion requests create only one completion", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("planner-completion-race@example.test");
    const plan = (await createPlan(client)).payload.plan;
    const exercise = plan.days[1].exercises[0];
    const path = `/api/plans/${plan.id}/exercises/${exercise.id}/completion`;
    const responses = await Promise.all([
        client.send(path, { method: "POST", body: { source: "manual" } }),
        client.send(path, { method: "POST", body: { source: "manual" } })
    ]);
    assert.deepEqual(responses.map(({ response }) => response.status).sort(), [201, 409]);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions").get().count, 1);
});

test("completion API validates source and rejects workout ownership or exercise mismatches", async (t) => {
    const { app, baseUrl } = await withServer(t, { planner: true });
    const owner = new ApiClient(baseUrl);
    await owner.signup("planner-completion-validation@example.test");
    const plan = (await createPlan(owner)).payload.plan;
    const plannedExercise = plan.days[1].exercises[0];
    const path = `/api/plans/${plan.id}/exercises/${plannedExercise.id}/completion`;

    for (const body of [
        { source: "automatic" },
        { source: "manual", user_id: plan.userId },
        { source: "manual", ownerId: plan.userId },
        { source: "manual", workout_id: "", workoutId: "also-provided" },
        { source: "manual", workout_id: "workout-id", extra: true }
    ]) {
        const invalid = await owner.send(path, { method: "POST", body });
        assert.equal(invalid.response.status, 400);
        assert.equal(invalid.payload.error.code, "VALIDATION_ERROR");
    }

    const wrongExerciseWorkout = await owner.createWorkout(sampleWorkout({ exercise: "lunge" }));
    const mismatch = await owner.send(path, {
        method: "POST",
        body: { source: "analyzer", workout_id: wrongExerciseWorkout.payload.workout.id }
    });
    assert.equal(mismatch.response.status, 400);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions").get().count, 0);

    const other = new ApiClient(baseUrl);
    await other.signup("planner-completion-other@example.test");
    const otherPlan = (await createPlan(other)).payload.plan;
    const otherExercise = otherPlan.days[1].exercises[0];
    const foreignWorkout = await owner.createWorkout(sampleWorkout());
    const foreignLink = await other.send(
        `/api/plans/${otherPlan.id}/exercises/${otherExercise.id}/completion`,
        { method: "POST", body: { source: "analyzer", workout_id: foreignWorkout.payload.workout.id } }
    );
    assert.equal(foreignLink.response.status, 400);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions").get().count, 0);
});

test("completion API hides another user's planned exercises", async (t) => {
    const { app, baseUrl } = await withServer(t, { planner: true });
    const owner = new ApiClient(baseUrl);
    await owner.signup("planner-completion-plan-owner@example.test");
    const plan = (await createPlan(owner)).payload.plan;
    const exercise = plan.days[1].exercises[0];
    const path = `/api/plans/${plan.id}/exercises/${exercise.id}/completion`;
    const ownerCompletion = await owner.send(path, { method: "POST", body: { source: "manual" } });
    assert.equal(ownerCompletion.response.status, 201);

    const other = new ApiClient(baseUrl);
    await other.signup("planner-completion-intruder@example.test");
    const complete = await other.send(path, { method: "POST", body: { source: "manual" } });
    assert.equal(complete.response.status, 404);
    const undo = await other.send(path, { method: "DELETE" });
    assert.equal(undo.response.status, 404);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions WHERE id = ?")
        .get(ownerCompletion.payload.completion.id).count, 1);
});

test("undo removes only the completion and keeps linked workout history intact", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("planner-completion-undo@example.test");
    const plan = (await createPlan(client)).payload.plan;
    const plannedExercise = plan.days[1].exercises[0];
    const workout = await client.createWorkout(sampleWorkout());
    const path = `/api/plans/${plan.id}/exercises/${plannedExercise.id}/completion`;
    const completion = await client.send(path, {
        method: "POST",
        body: { source: "analyzer", workout_id: workout.payload.workout.id }
    });
    assert.equal(completion.response.status, 201);

    const undone = await client.send(path, { method: "DELETE" });
    assert.equal(undone.response.status, 200);
    assert.deepEqual(undone.payload, { deleted: true });
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions WHERE id = ?")
        .get(completion.payload.completion.id).count, 0);

    const history = await client.send(`/api/workouts/${workout.payload.workout.id}`);
    assert.equal(history.response.status, 200);
    assert.equal(history.payload.workout.exercise, "squat");
    assert.equal(history.payload.workout.reps.length, 1);
    assert.equal(history.payload.workout.reps[0].feedback[0], "Good depth");
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM workout_reps WHERE workout_id = ?")
        .get(workout.payload.workout.id).count, 1);

    const missing = await client.send(path, { method: "DELETE" });
    assert.equal(missing.response.status, 404);
    assert.equal(missing.payload.error.code, "COMPLETION_NOT_FOUND");
});

test("failed undo rolls back and preserves the completion and workout history", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("planner-completion-undo-rollback@example.test");
    const plan = (await createPlan(client)).payload.plan;
    const exercise = plan.days[1].exercises[0];
    const workout = await client.createWorkout(sampleWorkout());
    const path = `/api/plans/${plan.id}/exercises/${exercise.id}/completion`;
    const completion = await client.send(path, {
        method: "POST",
        body: { source: "analyzer", workout_id: workout.payload.workout.id }
    });
    assert.equal(completion.response.status, 201);
    app.db.exec(`CREATE TRIGGER reject_test_completion_delete BEFORE DELETE ON exercise_completions
        BEGIN SELECT RAISE(ABORT, 'forced isolated undo failure'); END;`);
    t.mock.method(console, "error", () => {});

    const failedUndo = await client.send(path, { method: "DELETE" });
    assert.equal(failedUndo.response.status, 500);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions WHERE id = ?")
        .get(completion.payload.completion.id).count, 1);
    const history = await client.send(`/api/workouts/${workout.payload.workout.id}`);
    assert.equal(history.response.status, 200);
    assert.equal(history.payload.workout.reps.length, 1);
});

test("completion creation rolls back when the database rejects its insert", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("planner-completion-rollback@example.test");
    const plan = (await createPlan(client)).payload.plan;
    const exercise = plan.days[1].exercises[0];
    const path = `/api/plans/${plan.id}/exercises/${exercise.id}/completion`;
    app.db.exec(`CREATE TRIGGER reject_test_completion AFTER INSERT ON exercise_completions
        BEGIN
            UPDATE exercise_plans SET notes = 'trigger side effect' WHERE id = NEW.plan_id;
            SELECT RAISE(ABORT, 'forced isolated completion failure');
        END;`);
    t.mock.method(console, "error", () => {});

    const failed = await client.send(path, { method: "POST", body: { source: "manual" } });
    assert.equal(failed.response.status, 500);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM exercise_completions").get().count, 0);
    assert.equal(app.db.prepare("SELECT notes FROM exercise_plans WHERE id = ?").get(plan.id).notes, "Start light");
});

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

test("workout idempotency replays same payload and rejects key reuse with changed payload", async (t) => {
    const { client } = await withServer(t, { planner: true });
    await client.signup("idem-one@example.test");
    const key = "save-operation-0001";
    const first = await client.send("/api/workouts", { method: "POST", body: sampleWorkout(), headers: { "Idempotency-Key": key } });
    const replay = await client.send("/api/workouts", { method: "POST", body: sampleWorkout(), headers: { "Idempotency-Key": key } });
    assert.equal(first.response.status, 201);
    assert.equal(replay.response.status, 200);
    assert.deepEqual(replay.payload.workout, first.payload.workout);
    const conflict = await client.send("/api/workouts", { method: "POST", body: sampleWorkout({ notes: "different payload" }), headers: { "Idempotency-Key": key } });
    assert.equal(conflict.response.status, 409);
    assert.equal(conflict.payload.error.code, "IDEMPOTENCY_KEY_REUSED");
    const history = await client.send("/api/workouts");
    assert.equal(history.payload.workouts.length, 1);
});

test("concurrent workout idempotency requests create one record and keys are user-scoped", async (t) => {
    const { client } = await withServer(t, { planner: true });
    await client.signup("idem-a@example.test");
    const key = "concurrent-save-0001";
    const requests = await Promise.all(Array.from({ length: 5 }, () => client.send("/api/workouts", {
        method: "POST", body: sampleWorkout(), headers: { "Idempotency-Key": key }
    })));
    assert.equal(requests.filter(({ response }) => response.status === 201).length, 1);
    assert.equal(requests.filter(({ response }) => response.status === 200).length, 4);
    await client.send("/api/auth/logout", { method: "POST" });
    const other = new ApiClient(client.baseUrl);
    await other.signup("idem-b@example.test");
    const independent = await other.send("/api/workouts", { method: "POST", body: sampleWorkout(), headers: { "Idempotency-Key": key } });
    assert.equal(independent.response.status, 201);
});

test("invalid workout requests do not reserve an idempotency key", async (t) => {
    const { client } = await withServer(t, { planner: true });
    await client.signup("idem-invalid@example.test");
    const key = "invalid-save-0001";
    const invalid = await client.send("/api/workouts", { method: "POST", body: sampleWorkout({ formScore: 101 }), headers: { "Idempotency-Key": key } });
    assert.equal(invalid.response.status, 400);
    const valid = await client.send("/api/workouts", { method: "POST", body: sampleWorkout(), headers: { "Idempotency-Key": key } });
    assert.equal(valid.response.status, 201);
});

test("idempotency row failure rolls back workout and repetitions", async (t) => {
    const { app, client } = await withServer(t, { planner: true });
    await client.signup("idem-rollback@example.test");
    app.db.exec("CREATE TRIGGER reject_idem_insert BEFORE INSERT ON workout_idempotency_keys BEGIN SELECT RAISE(ABORT, 'forced idempotency failure'); END;");
    const result = await client.send("/api/workouts", { method: "POST", body: sampleWorkout(), headers: { "Idempotency-Key": "rollback-save-0001" } });
    assert.equal(result.response.status, 500);
    assert.equal((await client.send("/api/workouts")).payload.workouts.length, 0);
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

test("configured frontend origins receive credentialed CORS and lookalike origins are denied", async (t) => {
    const { client } = await withServer(t, {
        frontendOrigin: "https://formfit.example, https://preview.formfit.example"
    });
    const allowed = await client.send("/api/auth/me", {
        method: "OPTIONS",
        origin: "https://preview.formfit.example",
        headers: {
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, idempotency-key"
        }
    });
    assert.equal(allowed.response.status, 204);
    assert.equal(allowed.response.headers.get("access-control-allow-origin"), "https://preview.formfit.example");
    assert.equal(allowed.response.headers.get("access-control-allow-credentials"), "true");
    assert.equal(allowed.response.headers.get("access-control-allow-headers"), "Content-Type, Idempotency-Key");
    assert.match(allowed.response.headers.get("vary") || "", /Origin/i);

    const workoutPreflight = await client.send("/api/workouts", {
        method: "OPTIONS",
        origin: "https://formfit.example",
        headers: {
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, idempotency-key"
        }
    });
    assert.equal(workoutPreflight.response.status, 204);
    assert.equal(workoutPreflight.response.headers.get("access-control-allow-origin"), "https://formfit.example");
    assert.equal(workoutPreflight.response.headers.get("access-control-allow-headers"), "Content-Type, Idempotency-Key");

    const deniedPreflight = await client.send("/api/workouts", {
        method: "OPTIONS",
        origin: "https://unapproved-preview.example",
        headers: {
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, idempotency-key"
        }
    });
    assert.equal(deniedPreflight.response.status, 403);
    assert.equal(deniedPreflight.payload.error.code, "ORIGIN_DENIED");

    const denied = await client.send("/api/auth/me", {
        origin: "https://preview.formfit.example.attacker.test"
    });
    assert.equal(denied.response.status, 403);
    assert.equal(denied.payload.error.code, "ORIGIN_DENIED");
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
