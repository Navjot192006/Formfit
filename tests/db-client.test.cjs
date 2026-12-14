"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

function setTestGlobal(t, name, value) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
        configurable: true,
        enumerable: previous?.enumerable ?? true,
        writable: true,
        value
    });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, name, previous);
        else delete globalThis[name];
    });
}

function jsonResponse(payload, status = 200) {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get: (name) => name.toLowerCase() === "content-type" ? "application/json; charset=utf-8" : null },
        text: async () => JSON.stringify(payload)
    };
}

test("frontend API client maps planner methods through the existing request helper", async (t) => {
    const storage = new Map();
    const calls = [];
    const responses = [jsonResponse({ user: null })]; // db.js refreshes the existing session on import.
    setTestGlobal(t, "location", { port: "5500", protocol: "http:", hostname: "127.0.0.1" });
    setTestGlobal(t, "localStorage", {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key)
    });
    setTestGlobal(t, "fetch", async (url, options) => {
        calls.push({ url: String(url), options });
        const response = responses.shift();
        assert.ok(response, `No mocked response queued for ${url}`);
        return response;
    });

    const moduleUrl = pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?stage3a=${Date.now()}`;
    const api = await import(moduleUrl);
    calls.length = 0;
    const enqueue = (payload, status = 200) => responses.push(jsonResponse(payload, status));
    const expectRequest = (index, pathname, method = "GET", body) => {
        const call = calls[index];
        assert.ok(call, `Expected request ${index}`);
        assert.equal(call.url, `http://127.0.0.1:5501/api${pathname}`);
        assert.equal(call.options.method || "GET", method);
        assert.equal(call.options.credentials, "include");
        if (body !== undefined) {
            assert.equal(call.options.headers["Content-Type"], "application/json");
            assert.deepEqual(JSON.parse(call.options.body), body);
        } else {
            assert.equal(call.options.body, undefined);
        }
    };

    enqueue({ profile: { fitnessGoal: "strength" } });
    assert.deepEqual(await api.getFitnessProfile(), { fitnessGoal: "strength" });
    expectRequest(0, "/planner/profile");

    const profileChanges = { fitnessGoal: "fat-loss", equipment: ["dumbbells"] };
    enqueue({ profile: { ...profileChanges } });
    assert.deepEqual(await api.updateFitnessProfile(profileChanges), profileChanges);
    expectRequest(1, "/planner/profile", "PATCH", profileChanges);

    enqueue({ plans: [{ id: "plan-1", status: "active" }] });
    assert.deepEqual(await api.getExercisePlans({ status: "active" }), [{ id: "plan-1", status: "active" }]);
    expectRequest(2, "/plans?status=active");

    const planInput = { name: "Strength week", days: [{ dayOfWeek: 0, isRestDay: true, exercises: [] }] };
    enqueue({ plan: { id: "plan-1", ...planInput } });
    assert.deepEqual(await api.createExercisePlan(planInput), { id: "plan-1", ...planInput });
    expectRequest(3, "/plans", "POST", planInput);

    enqueue({ plan: { id: "plan/one", days: [] } });
    assert.deepEqual(await api.getExercisePlan("plan/one"), { id: "plan/one", days: [] });
    expectRequest(4, "/plans/plan%2Fone");

    const planChanges = { notes: "Updated" };
    enqueue({ plan: { id: "plan/one", ...planChanges } });
    assert.deepEqual(await api.updateExercisePlan("plan/one", planChanges), { id: "plan/one", ...planChanges });
    expectRequest(5, "/plans/plan%2Fone", "PATCH", planChanges);

    enqueue({ completion: { source: "manual", workoutId: null } });
    assert.deepEqual(await api.completePlannedExercise("plan/one", "exercise/one", { source: "manual" }), {
        source: "manual", workoutId: null
    });
    expectRequest(6, "/plans/plan%2Fone/exercises/exercise%2Fone/completion", "POST", { source: "manual" });

    enqueue({ completion: { source: "analyzer", workoutId: "workout-1" } });
    assert.deepEqual(await api.completePlannedExercise("plan-1", "exercise-1", {
        source: "analyzer", workoutId: "workout-1"
    }), { source: "analyzer", workoutId: "workout-1" });
    expectRequest(7, "/plans/plan-1/exercises/exercise-1/completion", "POST", {
        source: "analyzer", workout_id: "workout-1"
    });

    enqueue({ deleted: true });
    assert.equal(await api.undoPlannedExerciseCompletion("plan-1", "exercise-1"), true);
    expectRequest(8, "/plans/plan-1/exercises/exercise-1/completion", "DELETE");

    const generatedExercisePreview = { preview: { days: Array(7).fill({ isRestDay: true, exercises: [] }) }, generation: { source: "rules" } };
    enqueue(generatedExercisePreview);
    assert.deepEqual(await api.generateExercisePlan(), generatedExercisePreview);
    expectRequest(9, "/plans/generate", "POST", {});
    enqueue({ preview: { meals: [] }, generation: { source: "ai" } });
    assert.deepEqual(await api.generateDietPlan({ dietaryPreference: "vegan", allergies: ["milk"] }), {
        preview: { meals: [] }, generation: { source: "ai" }
    });
    expectRequest(10, "/diet/generate", "POST", { dietaryPreference: "vegan", allergies: ["milk"] });
    enqueue({ plans: [{ id: "diet-1" }] });
    assert.deepEqual(await api.getSavedDietPlans(), [{ id: "diet-1" }]);
    expectRequest(11, "/diet/plans");
    const dietPreview = { period: "one-day", meals: [], nutrition: { calories: 1500 } };
    enqueue({ plan: { id: "diet-2", ...dietPreview } });
    assert.deepEqual(await api.saveApprovedDietPlan(dietPreview), { id: "diet-2", ...dietPreview });
    expectRequest(12, "/diet/plans", "POST", { approved: true, preview: dietPreview });

    // Existing workout methods still use their original routes and request payloads.
    enqueue({ workouts: [{ id: "workout-1" }] });
    assert.deepEqual(await api.getWorkouts("ignored-user-id"), [{ id: "workout-1" }]);
    expectRequest(13, "/workouts");
    const workoutInput = { exercise: "squat", repCount: 1 };
    enqueue({ workout: { id: "workout-2", ...workoutInput } });
    assert.deepEqual(await api.createWorkout(workoutInput), { id: "workout-2", ...workoutInput });
    expectRequest(14, "/workouts", "POST", workoutInput);

    enqueue({ workout: { id: "workout/three", exercise: "squat" } });
    assert.deepEqual(await api.getWorkout("workout/three"), { id: "workout/three", exercise: "squat" });
    expectRequest(15, "/workouts/workout%2Fthree");
    const workoutChanges = { title: "Updated title" };
    enqueue({ workout: { id: "workout/three", ...workoutChanges } });
    assert.deepEqual(await api.updateWorkout("workout/three", workoutChanges), {
        id: "workout/three", ...workoutChanges
    });
    expectRequest(16, "/workouts/workout%2Fthree", "PATCH", workoutChanges);
    responses.push({ status: 204, ok: true, headers: { get: () => null }, text: async () => "" });
    assert.equal(await api.deleteWorkout("workout/three"), undefined);
    expectRequest(17, "/workouts/workout%2Fthree", "DELETE");
    enqueue({ deleted: 2 });
    assert.equal(await api.deleteAllWorkouts(), 2);
    expectRequest(18, "/workouts", "DELETE");

    assert.equal(storage.has("ff_session"), false);
    assert.equal([...storage.keys()].some((key) => /token|bearer|auth/i.test(key)), false);
});

test("frontend API client preserves planner HTTP and validation errors", async (t) => {
    const storage = new Map();
    const responses = [jsonResponse({ user: null })];
    setTestGlobal(t, "location", { port: "5500", protocol: "http:", hostname: "localhost" });
    setTestGlobal(t, "localStorage", {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key)
    });
    setTestGlobal(t, "fetch", async () => {
        const response = responses.shift();
        assert.ok(response, "No mocked response queued");
        return response;
    });
    const api = await import(pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?errors=${Date.now()}`);
    const errors = [
        [401, "AUTH_REQUIRED", "Please log in."],
        [404, "NOT_FOUND", "Plan not found."],
        [409, "COMPLETION_EXISTS", "Already complete."],
        [400, "VALIDATION_ERROR", "Choose a supported exercise."],
        [409, "GENERATION_IN_PROGRESS", "Exercise plan is being generated."],
        [422, "NO_SAFE_DIET_PLAN", "No safe diet plan is available."],
        [409, "DIET_PLAN_DUPLICATE", "This diet plan is already saved."],
        [401, "AUTH_REQUIRED", "Please log in to view saved plans."]
    ];
    const requests = [
        () => api.getFitnessProfile(),
        () => api.getExercisePlan("missing"),
        () => api.completePlannedExercise("plan", "exercise", { source: "manual" }),
        () => api.updateFitnessProfile({ fitnessGoal: "unknown" }),
        () => api.generateExercisePlan(),
        () => api.generateDietPlan({ dietaryPreference: "vegan", allergies: [] }),
        () => api.saveApprovedDietPlan({ period: "one-day", meals: [] }),
        () => api.getSavedDietPlans()
    ];
    for (let index = 0; index < errors.length; index++) {
        const [status, code, message] = errors[index];
        responses.push(jsonResponse({ error: { code, message } }, status));
        await assert.rejects(requests[index](), (error) => {
            assert.equal(error.name, "ApiError");
            assert.equal(error.status, status);
            assert.equal(error.code, code);
            assert.equal(error.message, message);
            return true;
        });
    }
});

test("frontend API client preserves production URL selection and existing session methods", async (t) => {
    const storage = new Map();
    const calls = [];
    const user = { id: "user-1", name: "Test User", email: "test@example.test" };
    const responses = [
        jsonResponse({ user: null }),
        jsonResponse({ user }),
        jsonResponse({ user }),
        { status: 204, ok: true, headers: { get: () => null }, text: async () => "" }
    ];
    setTestGlobal(t, "location", { port: "", protocol: "https:", hostname: "formfit.example", host: "formfit.example", href: "https://formfit.example/" });
    setTestGlobal(t, "localStorage", {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key)
    });
    setTestGlobal(t, "fetch", async (url, options) => {
        calls.push({ url: String(url), options });
        const response = responses.shift();
        assert.ok(response, `No mocked response queued for ${url}`);
        return response;
    });

    const api = await import(pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?session=${Date.now()}`);
    assert.equal(calls[0].url, "https://formfit-mp8d.onrender.com/api/auth/me");
    assert.equal(calls[0].options.credentials, "include");

    assert.deepEqual(await api.signup({ name: user.name, email: user.email, password: "safe-test-password" }), user);
    assert.equal(api.getCurrentUser().id, user.id);
    assert.equal(calls[1].url, "https://formfit-mp8d.onrender.com/api/auth/signup");
    assert.equal(calls[1].options.method, "POST");
    assert.equal(calls[1].options.credentials, "include");
    assert.deepEqual(JSON.parse(calls[1].options.body), {
        name: user.name, email: user.email, password: "safe-test-password"
    });

    assert.deepEqual(await api.login({ email: user.email, password: "safe-test-password" }), user);
    assert.equal(calls[2].url, "https://formfit-mp8d.onrender.com/api/auth/login");
    assert.equal(calls[2].options.credentials, "include");
    assert.deepEqual(JSON.parse(calls[2].options.body), {
        email: user.email, password: "safe-test-password", remember: false
    });

    await api.logout();
    assert.equal(calls[3].url, "https://formfit-mp8d.onrender.com/api/auth/logout");
    assert.equal(calls[3].options.method, "POST");
    assert.equal(calls[3].options.credentials, "include");
    assert.equal(api.getCurrentUser(), null);
    assert.equal([...storage.keys()].some((key) => /token|bearer|auth/i.test(key)), false);
});

test("Vercel same-origin API configuration keeps authenticated requests on the frontend site", async (t) => {
    const calls = [];
    const responses = [jsonResponse({ user: null })];
    setTestGlobal(t, "location", {
        port: "",
        protocol: "https:",
        hostname: "formfit-kappa.vercel.app",
        host: "formfit-kappa.vercel.app",
        href: "https://formfit-kappa.vercel.app/"
    });
    setTestGlobal(t, "FORMFIT_API_BASE_URL", "/api");
    setTestGlobal(t, "localStorage", {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {}
    });
    setTestGlobal(t, "fetch", async (url, options) => {
        calls.push({ url: String(url), options });
        return responses.shift();
    });

    await import(pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?same-origin=${Date.now()}`);
    assert.equal(calls[0].url, "https://formfit-kappa.vercel.app/api/auth/me");
    assert.equal(calls[0].options.credentials, "include");
});

test("frontend can refresh the authenticated user from the server instead of trusting a stale cache", async (t) => {
    const storage = new Map();
    const calls = [];
    const responses = [jsonResponse({ user: null })];
    setTestGlobal(t, "location", { port: "5500", protocol: "http:", hostname: "127.0.0.1" });
    setTestGlobal(t, "localStorage", {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, String(value)),
        removeItem: (key) => storage.delete(key)
    });
    setTestGlobal(t, "fetch", async (url, options) => {
        calls.push({ url: String(url), options });
        const response = responses.shift();
        assert.ok(response, "No mocked response queued");
        return response;
    });

    const api = await import(pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?refresh-user=${Date.now()}`);
    const signedInUser = { id: "server-user", name: "Server User", role: "teacher" };
    responses.push(jsonResponse({ user: signedInUser }));
    assert.deepEqual(await api.refreshCurrentUser(), signedInUser);
    assert.deepEqual(api.getCurrentUser(), signedInUser);
    assert.equal(calls[1].url, "http://127.0.0.1:5501/api/auth/me");
    assert.equal(calls[1].options.credentials, "include");
    assert.equal(calls[1].options.cache, "no-store");

    responses.push(jsonResponse({ user: null }));
    assert.equal(await api.refreshCurrentUser(), null);
    assert.equal(api.getCurrentUser(), null);
});

test("frontend API client uses an explicitly configured deployed backend URL", async (t) => {
    const calls = [];
    const responses = [jsonResponse({ user: null })];
    setTestGlobal(t, "location", {
        port: "",
        protocol: "https:",
        hostname: "formfit.example",
        href: "https://formfit.example/planner.html"
    });
    setTestGlobal(t, "FORMFIT_API_BASE_URL", "https://api.formfit.example");
    setTestGlobal(t, "localStorage", {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {}
    });
    setTestGlobal(t, "fetch", async (url, options) => {
        calls.push({ url: String(url), options });
        return responses.shift();
    });

    const api = await import(pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?configured=${Date.now()}`);
    assert.equal(calls[0].url, "https://api.formfit.example/api/auth/me");
    assert.equal(calls[0].options.credentials, "include");
    assert.equal(api.getCurrentUser(), null);
});

test("frontend served directly by the local API keeps API requests on localhost:5501", async (t) => {
    const calls = [];
    setTestGlobal(t, "location", {
        port: "5501",
        protocol: "http:",
        hostname: "127.0.0.1",
        host: "127.0.0.1:5501",
        href: "http://127.0.0.1:5501/signup.html"
    });
    setTestGlobal(t, "FORMFIT_API_BASE_URL", "");
    setTestGlobal(t, "localStorage", {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {}
    });
    setTestGlobal(t, "fetch", async (url) => {
        calls.push(String(url));
        return jsonResponse({ user: null });
    });

    await import(pathToFileURL(path.resolve(__dirname, "../db.js")).href + `?local-server=${Date.now()}`);
    assert.equal(calls[0], "http://127.0.0.1:5501/api/auth/me");
});
