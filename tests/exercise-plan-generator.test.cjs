"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { exercises } = require("../exercise-library.json");
const {
    generateRuleBasedExercisePlan,
    getCompatibleExercises,
    validateGeneratedPlanRules
} = require("../server/exercise-plan-generator.cjs");

function profile(overrides = {}) {
    return {
        fitnessGoal: "general-fitness",
        experienceLevel: "beginner",
        equipment: ["bodyweight", "dumbbells"],
        workoutDays: 3,
        durationMinutes: 45,
        preferredExerciseIds: ["squat", "dumbbell-row"],
        avoidedExerciseIds: ["burpee"],
        setting: "home",
        ...overrides
    };
}

test("rule-based generator is deterministic and returns a complete validated seven-day plan", () => {
    const savedProfile = profile();
    const first = generateRuleBasedExercisePlan(savedProfile, "2026-12-13");
    const second = generateRuleBasedExercisePlan(savedProfile, "2026-12-13");
    assert.deepEqual(first, second);
    assert.equal(first.days.length, 7);
    assert.equal(first.days.filter((day) => !day.isRestDay).length, savedProfile.workoutDays);
    assert.ok(first.days.every((day, index) => day.dayOfWeek === index && day.sortOrder === index));
    assert.ok(first.days.filter((day) => day.isRestDay).every((day) => day.exercises.length === 0));
    assert.deepEqual(validateGeneratedPlanRules(first, savedProfile), []);
});

test("rule-based generation respects equipment, experience, avoided exercises and preferences", () => {
    const savedProfile = profile({
        equipment: ["bodyweight"],
        preferredExerciseIds: ["jumping-jack"],
        experienceLevel: "beginner"
    });
    const draft = generateRuleBasedExercisePlan(savedProfile, "2026-12-13");
    const chosenIds = draft.days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId));
    const compatible = new Map(getCompatibleExercises(savedProfile).map((exercise) => [exercise.id, exercise]));
    assert.ok(chosenIds.includes("jumping-jack"));
    assert.ok(!chosenIds.includes("burpee"));
    for (const id of chosenIds) {
        const entry = compatible.get(id);
        assert.ok(entry, `${id} must be compatible with the profile`);
        assert.ok(entry.equipment.some((item) => savedProfile.equipment.includes(item)));
        assert.equal(entry.difficulty, "beginner");
    }
    assert.deepEqual(validateGeneratedPlanRules(draft, savedProfile, exercises), []);
});

test("fitness goals influence exercise selection without changing the catalog IDs", () => {
    const forGoal = (fitnessGoal) => generateRuleBasedExercisePlan(
        profile({ fitnessGoal, equipment: ["bodyweight"], preferredExerciseIds: [] }), "2026-12-13"
    );
    const strength = forGoal("strength");
    const flexibility = forGoal("flexibility");
    const selected = (draft) => new Set(draft.days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId)));
    const strengthIds = selected(strength);
    const flexibilityIds = selected(flexibility);
    assert.notDeepEqual([...strengthIds].sort(), [...flexibilityIds].sort());
    assert.ok([...strengthIds].every((id) => exercises.some((exercise) => exercise.id === id)));
    assert.ok([...flexibilityIds].every((id) => exercises.some((exercise) => exercise.id === id)));
    assert.deepEqual(validateGeneratedPlanRules(strength, profile({ fitnessGoal: "strength", equipment: ["bodyweight"], preferredExerciseIds: [] })), []);
    assert.deepEqual(validateGeneratedPlanRules(flexibility, profile({ fitnessGoal: "flexibility", equipment: ["bodyweight"], preferredExerciseIds: [] })), []);
});

test("unsupported profile values and profiles with no matching equipment fail safely", () => {
    assert.throws(() => generateRuleBasedExercisePlan(profile({ fitnessGoal: "unknown" }), "2026-12-13"), /goal is unsupported/);
    assert.throws(() => generateRuleBasedExercisePlan(profile({ equipment: ["unknown"] }), "2026-12-13"), /equipment selection is unsupported/);
    assert.throws(() => generateRuleBasedExercisePlan(profile({ equipment: [] }), "2026-12-13"), /No exercises match/);
});
