const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const plannerDataUrl = pathToFileURL(path.join(__dirname, "..", "planner-data.js"));
const plannerAccessUrl = pathToFileURL(path.join(__dirname, "..", "planner-access.js"));

test("planner profile accepts only supported preferences and library IDs", async () => {
    const { validateProfileDraft } = await import(plannerDataUrl.href);
    const good = {
        fitnessGoal: "strength",
        experienceLevel: "beginner",
        equipment: ["bodyweight", "dumbbells"],
        equipmentCustom: "Pull-up bar",
        workoutDays: 4,
        durationMinutes: 45,
        preferredExerciseIds: ["squat"],
        avoidedExerciseIds: ["plank"],
        setting: "home"
    };
    assert.deepEqual(validateProfileDraft(good), []);
    assert.match(validateProfileDraft({ ...good, fitnessGoal: "lose-weight-fast" })[0], /goal/i);
    assert.match(validateProfileDraft({ ...good, preferredExerciseIds: ["made-up-exercise"] })[0], /library/i);
    assert.match(validateProfileDraft({ ...good, preferredExerciseIds: ["squat"], avoidedExerciseIds: ["squat"] })[0], /both/i);
    assert.match(validateProfileDraft({ ...good, workoutDays: 7 })[0], /2 and 6/);
});

test("planner profile screen excludes age, body measurements, and medical fields", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "planner.html"), "utf8");
    for (const unsupported of ["name=\"age\"", "name=\"height\"", "name=\"weight\"", "name=\"medicalLimitations\""]) {
        assert.equal(html.includes(unsupported), false, `${unsupported} should not be present`);
    }
    assert.doesNotMatch(html, /plannerGate|plannerLoginLink|SIGN IN REQUIRED|Sign in to continue/);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, "page element IDs should be unique");
});

test("planner navigation sends guests through sign-in and signed-in users to the planner", async () => {
    const { plannerEntryHref, postLoginDestination } = await import(plannerAccessUrl.href);
    assert.equal(plannerEntryHref(null), "login.html?next=planner.html");
    assert.equal(plannerEntryHref({ guestId: "guest" }), "login.html?next=planner.html");
    assert.equal(plannerEntryHref({ id: "user-1" }), "planner.html");
    const navSource = fs.readFileSync(path.join(__dirname, "..", "nav-auth.js"), "utf8");
    assert.match(navSource, /plannerEntryHref\(user\)/);
    assert.match(navSource, /desktop\.appendChild\(link\)/);
    assert.match(navSource, /mobile\.appendChild\(link\)/);
    assert.equal(postLoginDestination("user", "planner.html"), "planner.html");
    assert.equal(postLoginDestination("teacher", "planner.html"), "planner.html");
    assert.equal(postLoginDestination("teacher", null), "coach-hub.html");
    assert.equal(postLoginDestination("user", "https://example.com"), "history.html");
    const authSource = fs.readFileSync(path.join(__dirname, "..", "auth.js"), "utf8");
    assert.match(authSource, /postLoginDestination\(account\.role, requestedNext\)/);
    assert.equal((authSource.match(/if \(user\) location\.replace\(postLoginDestination\(user\.role, requestedNext\)\)/g) || []).length, 2,
        "already signed-in users should return to the requested page from login and signup");
    assert.match(authSource, /const requestedNext = new URLSearchParams\(location\.search\)\.get\("next"\)/);
});

function validDays() {
    return Array.from({ length: 7 }, (_, dayOfWeek) => {
        const isRestDay = [0, 2, 4].includes(dayOfWeek);
        return {
            dayOfWeek,
            isRestDay,
            title: "",
            exercises: isRestDay ? [] : [{
                exerciseId: "squat", sets: "3", reps: "8", durationSeconds: "", restSeconds: "60", notes: ""
            }]
        };
    });
}

test("manual plan form builds the backend weekly request shape", async () => {
    const { buildPlanPayload } = await import(plannerDataUrl.href);
    const { plan, errors } = buildPlanPayload({
        name: "Strength week", fitnessGoal: "strength", experienceLevel: "beginner", status: "draft", notes: ""
    }, validDays());
    assert.deepEqual(errors, []);
    assert.deepEqual(Object.keys(plan), ["name", "fitnessGoal", "experienceLevel", "status", "notes", "days"]);
    assert.equal(plan.days.length, 7);
    assert.deepEqual(plan.days.map(({ dayOfWeek, sortOrder }) => [dayOfWeek, sortOrder]),
        [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6]]);
    assert.deepEqual(plan.days[0].exercises, []);
    assert.deepEqual(plan.days[1].exercises[0], {
        exerciseId: "squat", sortOrder: 0, sets: 3, reps: 8, durationSeconds: null, restSeconds: 60, notes: ""
    });
    assert.equal(Object.hasOwn(plan, "user_id"), false);
});

test("weekly validation catches missing or repeated weekdays and invalid rest/workout days", async () => {
    const { buildPlanPayload, validatePlanDraft } = await import(plannerDataUrl.href);
    const fields = { name: "Week", fitnessGoal: "strength", experienceLevel: "beginner", status: "draft", notes: "" };
    const duplicate = validDays();
    duplicate[6].dayOfWeek = 5;
    assert.match(buildPlanPayload(fields, duplicate).errors.join(" "), /exactly once/i);
    assert.match(buildPlanPayload(fields, validDays().slice(1)).errors.join(" "), /seven days/i);
    const restHasExercise = validDays();
    restHasExercise[0].exercises = [{ exerciseId: "squat", sets: "3", reps: "8", restSeconds: "60" }];
    const restPlan = buildPlanPayload(fields, validDays()).plan;
    restPlan.days[0].exercises = restHasExercise[0].exercises;
    assert.match(validatePlanDraft(restPlan).join(" "), /rest day/i);
    const noWorkoutExercise = validDays();
    noWorkoutExercise[1].exercises = [];
    assert.match(buildPlanPayload(fields, noWorkoutExercise).errors.join(" "), /needs at least one exercise/i);
});

test("weekly validation catches unsupported exercise IDs and prescription ranges", async () => {
    const { buildPlanPayload } = await import(plannerDataUrl.href);
    const fields = { name: "Week", fitnessGoal: null, experienceLevel: null, status: "draft", notes: "" };
    const invalidId = validDays();
    invalidId[1].exercises[0].exerciseId = "invented";
    assert.match(buildPlanPayload(fields, invalidId).errors.join(" "), /exercise library/i);
    const invalidPrescription = validDays();
    invalidPrescription[1].exercises[0].sets = "21";
    invalidPrescription[1].exercises[0].reps = "";
    invalidPrescription[1].exercises[0].durationSeconds = "";
    assert.match(buildPlanPayload(fields, invalidPrescription).errors.join(" "), /Sets must be from 1 to 20/i);
    assert.match(buildPlanPayload(fields, invalidPrescription).errors.join(" "), /needs reps, duration/i);

    for (const [field, value, expected] of [
        ["reps", "101", /Reps must be a whole number from 1 to 100/i],
        ["durationSeconds", "7201", /Duration must be a whole number from 1 to 7200/i],
        ["restSeconds", "601", /Rest must be a whole number from 0 to 600/i]
    ]) {
        const invalid = validDays();
        invalid[1].exercises[0][field] = value;
        assert.match(buildPlanPayload(fields, invalid).errors.join(" "), expected);
    }
});

test("planner access gate and plan list loading, empty, ready, and error states are explicit", async () => {
    const { planListState } = await import(plannerDataUrl.href);
    const { canAccessPlanner } = await import(plannerAccessUrl.href);
    assert.equal(canAccessPlanner(null), false);
    assert.equal(canAccessPlanner({ guestId: "guest-session" }), false);
    assert.equal(canAccessPlanner({ id: "guest-user", role: "guest" }), false);
    assert.equal(canAccessPlanner({ id: "user-1" }), true);
    assert.equal(planListState({ loading: true }), "loading");
    assert.equal(planListState({ plans: [] }), "empty");
    assert.equal(planListState({ plans: [{ id: "plan-1" }] }), "plans");
    assert.equal(planListState({ error: new Error("offline") }), "error");
});

test("planner verifies the live session and redirects unauthenticated users without a sign-in card", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "planner.js"), "utf8");
    assert.match(source, /user = await refreshCurrentUser\(\)/);
    assert.match(source, /if \(!canAccessPlanner\(user\)\) \{\s*showLoginRequired\(\)/);
    assert.match(source, /location\.replace\("login\.html\?next=planner\.html"\)/);
    assert.match(source, /const user = await refreshCurrentUser\(\)/);
    assert.match(source, /Your account is signed in, but the planner rejected this request/);
    assert.match(source, /We couldn't verify your sign-in\. Check your connection and reload the planner/);
    assert.match(source, /window\.addEventListener\("storage", \(event\) => \{\s*if \(event\.key === "ff_current_user"\) void initialize\(\)/);
});

test("planner screen maps API authentication, missing-plan, and conflict errors clearly", async () => {
    const { plannerErrorMessage } = await import(plannerDataUrl.href);
    assert.match(plannerErrorMessage({ status: 401 }), /session has expired/i);
    assert.match(plannerErrorMessage({ status: 404 }), /could not be found/i);
    assert.equal(plannerErrorMessage({ status: 409, message: "Conflict" }), "Conflict");
    assert.equal(plannerErrorMessage({ message: "Network failed" }), "Network failed");
});

test("profile screen operations load existing profile and save only validated profile fields", async () => {
    const { loadFitnessProfile, saveFitnessProfile, validateProfileDraft } = await import(plannerDataUrl.href);
    const existing = { fitnessGoal: "strength", workoutDays: 4, preferredExerciseIds: ["squat"] };
    let reads = 0;
    assert.equal(await loadFitnessProfile(async () => { reads += 1; return existing; }), existing);
    assert.equal(reads, 1);

    const profile = {
        fitnessGoal: "strength", experienceLevel: "beginner", equipment: ["bodyweight"],
        equipmentCustom: "", workoutDays: 4, durationMinutes: 45,
        preferredExerciseIds: ["squat"], avoidedExerciseIds: [], setting: "home"
    };
    let savedPayload;
    const result = await saveFitnessProfile(profile, async (payload) => {
        savedPayload = payload;
        return { ...payload, userId: "user-1" };
    });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(savedPayload, profile);
    assert.equal(Object.hasOwn(savedPayload, "user_id"), false);

    let invalidSaveCalled = false;
    const invalid = await saveFitnessProfile({ ...profile, workoutDays: 7 }, async () => { invalidSaveCalled = true; });
    assert.ok(validateProfileDraft({ ...profile, workoutDays: 7 }).length > 0);
    assert.ok(invalid.errors.length > 0);
    assert.equal(invalidSaveCalled, false);
    await assert.rejects(saveFitnessProfile(profile, async () => { throw Object.assign(new Error("API unavailable"), { status: 503 }); }), /API unavailable/);
});

test("weekly plan operations list, read, create, and edit through the matching API method", async () => {
    const { loadWeeklyPlan, loadWeeklyPlans, saveWeeklyPlan } = await import(plannerDataUrl.href);
    const listResult = [{ id: "plan-1", status: "active" }];
    let listArgs;
    assert.equal(await loadWeeklyPlans(async (args) => { listArgs = args; return listResult; }, "active"), listResult);
    assert.deepEqual(listArgs, { status: "active" });
    assert.deepEqual(await loadWeeklyPlans(async (args) => args), {});
    let readId;
    assert.equal(await loadWeeklyPlan(async (id) => { readId = id; return listResult[0]; }, "plan/1"), listResult[0]);
    assert.equal(readId, "plan/1");

    const plan = {
        name: "Strength week", fitnessGoal: "strength", experienceLevel: "beginner", status: "draft", notes: "",
        days: validDays().map((day) => ({
            dayOfWeek: day.dayOfWeek, isRestDay: day.isRestDay, title: day.title, sortOrder: day.dayOfWeek,
            exercises: day.exercises.map((exercise, sortOrder) => ({ ...exercise, sortOrder, sets: 3, reps: 8, durationSeconds: null, restSeconds: 60 }))
        }))
    };
    let created;
    let updated;
    const createResult = await saveWeeklyPlan(plan, null, {
        createPlan: async (payload) => { created = payload; return { ...payload, id: "plan-new" }; },
        updatePlan: async () => { throw new Error("should not update a new plan"); }
    });
    assert.equal(createResult.plan.id, "plan-new");
    assert.equal(created, plan);

    const updateResult = await saveWeeklyPlan(plan, "plan-old", {
        createPlan: async () => { throw new Error("should not create while editing"); },
        updatePlan: async (id, payload) => { updated = { id, payload }; return { ...payload, id }; }
    });
    assert.equal(updateResult.plan.id, "plan-old");
    assert.deepEqual(updated, { id: "plan-old", payload: plan });

    let createInvalidCalled = false;
    const invalid = await saveWeeklyPlan({ ...plan, days: plan.days.slice(1) }, null, {
        createPlan: async () => { createInvalidCalled = true; }, updatePlan: async () => {}
    });
    assert.ok(invalid.errors.length > 0);
    assert.equal(createInvalidCalled, false);
    await assert.rejects(saveWeeklyPlan(plan, "plan-old", {
        createPlan: async () => {}, updatePlan: async () => { throw Object.assign(new Error("Plan API failed"), { status: 409 }); }
    }), /Plan API failed/);
});

test("planner HTML escapes interpolated user and API strings", async () => {
    const { escapePlannerHtml } = await import(plannerDataUrl.href);
    assert.equal(escapePlannerHtml(`<script>&"'`), "&lt;script&gt;&amp;&quot;&#39;");
    const source = fs.readFileSync(path.join(__dirname, "..", "planner.js"), "utf8");
    assert.match(source, /escapePlannerHtml as escapeHtml/);
    assert.match(source, /escapeHtml\(plan\.name\)/);
    assert.match(source, /escapeHtml\(plannerErrorMessage\(error\)\)/);
});

test("diet request requires an explicit preference and either allergies or a no-allergy confirmation", async () => {
    const { buildDietRequest } = await import(plannerDataUrl.href);
    assert.match(buildDietRequest({}).errors.join(" "), /Choose vegetarian/);
    assert.match(buildDietRequest({ dietaryPreference: "vegan" }).errors.join(" "), /allergies/);
    assert.deepEqual(buildDietRequest({
        dietaryPreference: "vegetarian", allergies: ["peanuts", "milk"], noKnownAllergies: false
    }), { errors: [], request: { dietaryPreference: "vegetarian", allergies: ["peanuts", "milk"] } });
    assert.deepEqual(buildDietRequest({
        dietaryPreference: "eggetarian", allergies: [], noKnownAllergies: true
    }), { errors: [], request: { dietaryPreference: "eggetarian", allergies: [] } });
    for (const preference of ["vegetarian", "eggetarian", "non-vegetarian", "vegan"]) {
        assert.deepEqual(buildDietRequest({ dietaryPreference: preference, allergies: [], noKnownAllergies: true }).errors, []);
    }
    assert.match(buildDietRequest({
        dietaryPreference: "vegan", allergies: ["unknown"], noKnownAllergies: false
    }).errors.join(" "), /supported list/);
    assert.match(buildDietRequest({
        dietaryPreference: "vegan", allergies: ["milk"], noKnownAllergies: true
    }).errors.join(" "), /Select known allergies/);
});

test("exercise and Indian diet planner controls are wired to preview, approval, and history APIs", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "planner.html"), "utf8");
    const source = fs.readFileSync(path.join(__dirname, "..", "planner.js"), "utf8");
    const api = fs.readFileSync(path.join(__dirname, "..", "db.js"), "utf8");
    for (const id of ["dietTab", "dietPanel", "generateExerciseButton", "exercisePreview", "dietForm", "dietPreference", "noKnownAllergies", "dietPreview", "loadDietPlansButton", "savedDietPlans"]) {
        assert.match(html, new RegExp(`id="${id}"`));
    }
    for (const preference of ["vegetarian", "eggetarian", "non-vegetarian", "vegan"]) assert.ok(html.includes(`value="${preference}"`));
    assert.match(source, /runExclusiveAction\(plannerRequests, "exercise-generate", generateExercisePlan\)/);
    assert.match(source, /createExercisePlan\(exercisePreview\)/);
    assert.match(source, /generateDietPlan\(draft\.request\)/);
    assert.match(source, /saveApprovedDietPlan\(dietPreview\)/);
    assert.match(source, /getSavedDietPlans\(\)/);
    assert.match(source, /runExclusiveAction\(plannerRequests, "exercise-generate"/);
    assert.match(source, /runExclusiveAction\(plannerRequests, "diet-generate"/);
    assert.match(source, /cancelExercisePreview/);
    assert.match(source, /cancelDietPreview/);
    assert.match(source, /escapeHtml\(food\.foodName\)/);
    assert.match(source, /escapeHtml\(exercise\.notes\)/);
    assert.match(api, /export async function generateExercisePlan/);
    assert.match(api, /export async function generateDietPlan/);
    assert.match(api, /export async function saveApprovedDietPlan/);
});

test("completion actions send manual or analyzer source and undo only calls the completion API", async () => {
    const { saveExerciseCompletion, removeExerciseCompletion, findMatchingAnalyzerWorkouts } = await import(plannerDataUrl.href);
    const requests = [];
    const complete = async (planId, plannedExerciseId, options) => {
        requests.push({ method: "POST", planId, plannedExerciseId, options });
        return { id: "completion-1", planId, plannedExerciseId, ...options };
    };
    const undo = async (planId, plannedExerciseId) => {
        requests.push({ method: "DELETE", planId, plannedExerciseId });
        return true;
    };
    const manual = await saveExerciseCompletion(complete, "plan-1", "planned-1", { source: "manual" });
    assert.equal(manual.source, "manual");
    const linked = await saveExerciseCompletion(complete, "plan-1", "planned-2", { source: "analyzer", workoutId: "workout-9" });
    assert.equal(linked.workoutId, "workout-9");
    assert.equal(await removeExerciseCompletion(undo, "plan-1", "planned-1"), true);
    assert.deepEqual(requests.map(({ method }) => method), ["POST", "POST", "DELETE"]);
    assert.equal(requests.some((request) => /workout/i.test(request.method) && request.method !== "POST"), false);
    assert.deepEqual(findMatchingAnalyzerWorkouts([
        { id: "w1", exercise: "squat" }, { id: "w2", exercise: "plank" }, { id: "w3", exercise: "squat" }
    ], "squat").map(({ id }) => id), ["w1", "w3"]);
});

test("completion requests block duplicate submissions and progress counts known completions", async () => {
    const { runCompletionAction, calculateCompletionProgress, completionMapFromPlan } = await import(plannerDataUrl.href);
    const pending = new Set();
    let finish;
    let calls = 0;
    const action = () => runCompletionAction(pending, "plan:exercise", () => {
        calls += 1;
        return new Promise((resolve) => { finish = resolve; });
    });
    const first = action();
    const duplicate = await action();
    assert.equal(duplicate.duplicate, true);
    assert.equal(calls, 1);
    finish({ source: "manual" });
    assert.deepEqual(await first, { duplicate: false, result: { source: "manual" } });
    assert.equal(pending.size, 0);

    const plan = { days: [
        { isRestDay: true, exercises: [] },
        { isRestDay: false, exercises: [{ id: "a" }, { id: "b" }] },
        { isRestDay: true, exercises: [] },
        { isRestDay: false, exercises: [{ id: "c" }] }
    ] };
    const completions = new Map([["a", { source: "manual" }]]);
    assert.deepEqual(calculateCompletionProgress(plan, completions), {
        total: 3, completed: 1, pending: 2, percentage: 33
    });
    completions.set("b", { source: "analyzer" });
    assert.deepEqual(calculateCompletionProgress(plan, completions), {
        total: 3, completed: 2, pending: 1, percentage: 67
    });
    completions.delete("b");
    completions.delete("a");
    assert.deepEqual(calculateCompletionProgress(plan, completions), {
        total: 3, completed: 0, pending: 3, percentage: 0
    });
    assert.deepEqual(calculateCompletionProgress({ days: [] }), { total: 0, completed: 0, pending: 0, percentage: 0 });

    // Simulate opening the plan again after a full browser refresh.
    const refreshedPlan = { days: [
        { isRestDay: true, exercises: [] },
        { isRestDay: false, exercises: [
            { id: "saved-manual", completion: { id: "c1", source: "manual", workoutId: null, completedAt: "2026-01-01" } },
            { id: "saved-analyzer", completion: { id: "c2", source: "analyzer", workoutId: "w1", completedAt: "2026-01-02" } },
            { id: "still-pending", completion: null }
        ] }
    ] };
    const restored = completionMapFromPlan(refreshedPlan);
    assert.equal(restored.get("saved-manual").source, "manual");
    assert.equal(restored.get("saved-analyzer").workoutId, "w1");
    assert.equal(restored.has("still-pending"), false);
    assert.deepEqual(calculateCompletionProgress(refreshedPlan, restored), {
        total: 3, completed: 2, pending: 1, percentage: 67
    });
});

test("failed completion undo preserves client completion state and errors remain visible", async () => {
    const { removeExerciseCompletion, saveExerciseCompletion, plannerErrorMessage } = await import(plannerDataUrl.href);
    const record = { id: "completion-1", source: "analyzer", workoutId: "workout-7" };
    const history = [{ id: "workout-7", exercise: "squat", reps: [{ repNumber: 1 }] }];
    const completionState = new Map([["planned-1", record]]);
    await assert.rejects(removeExerciseCompletion(async () => {
        throw Object.assign(new Error("This planned exercise has no completion to undo."), {
            status: 404,
            code: "COMPLETION_NOT_FOUND"
        });
    }, "plan-1", "planned-1", completionState), /no completion to undo/);
    assert.equal(completionState.get("planned-1"), record);
    assert.equal(history[0].id, record.workoutId);
    assert.equal(history[0].reps.length, 1);
    assert.match(plannerErrorMessage({ status: 404, code: "COMPLETION_NOT_FOUND" }), /no completion to undo/);
    assert.equal(await removeExerciseCompletion(async () => true, "plan-1", "planned-1", completionState), true);
    assert.equal(completionState.has("planned-1"), false);
    assert.equal(history[0].id, record.workoutId);
    assert.equal(history[0].reps.length, 1);

    const pendingState = new Map([["planned-1", record]]);
    await assert.rejects(saveExerciseCompletion(async () => {
        throw Object.assign(new Error("Completion request failed"), { status: 503 });
    }, "plan-1", "planned-2", { source: "manual" }, pendingState), /Completion request failed/);
    assert.equal(pendingState.has("planned-2"), false);
    assert.equal(pendingState.get("planned-1"), record);
});
