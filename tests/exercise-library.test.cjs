"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

let library;
let analyzerConfig;

test.before(async () => {
    library = await import("../exercise-library.js");
    analyzerConfig = await import("../exercise-config.json", { with: { type: "json" } });
});

test("library includes every analyzer exercise exactly once with camera support", () => {
    const analyzerIds = analyzerConfig.default.exercises.map(({ id }) => id);
    const catalogIds = library.getExerciseLibrary().map(({ id }) => id);
    assert.equal(new Set(catalogIds).size, catalogIds.length);
    for (const id of analyzerIds) {
        const exercise = library.getExerciseById(id);
        assert.ok(exercise, `missing analyzer exercise ${id}`);
        assert.equal(exercise.analyzerCompatible, true);
        assert.equal(exercise.analyzerId, id);
        assert.ok(exercise.cameraGuide);
    }
    assert.deepEqual(library.getAnalyzerCompatibleIds(), analyzerIds);
    assert.equal(library.getExerciseLibrary().filter((item) => item.analyzerCompatible).length, 7);
});

test("planner-only exercises never claim analyzer support", () => {
    const floorPress = library.getExerciseById("dumbbell-floor-press");
    assert.equal(floorPress.analyzerCompatible, false);
    assert.equal(floorPress.analyzerId, null);
    assert.equal(library.isAnalyzerCompatible("dumbbell-floor-press"), false);
    assert.equal(library.isAnalyzerCompatible("squat"), true);
    assert.equal(library.getExerciseById("missing-move"), null);
});

test("search and filters match name, category, equipment, difficulty and type", () => {
    const byName = library.searchExercises({ query: "floor press" });
    assert.equal(byName.length, 1);
    assert.equal(byName[0].id, "dumbbell-floor-press");

    const chest = library.searchExercises({ category: "chest" });
    assert.ok(chest.every((item) => item.category === "chest"));
    assert.ok(chest.some((item) => item.id === "push-up"));

    const bands = library.searchExercises({ equipment: "resistance-bands" });
    assert.ok(bands.length >= 2);
    assert.ok(bands.every((item) => item.equipment.includes("resistance-bands")));

    const noEquipment = library.searchExercises({ equipment: "no-equipment" });
    assert.ok(noEquipment.every((item) => item.equipment.includes("bodyweight")));

    const beginnerHolds = library.searchExercises({ difficulty: "beginner", exerciseType: "hold" });
    assert.ok(beginnerHolds.some((item) => item.id === "plank"));
    assert.ok(beginnerHolds.every((item) => item.difficulty === "beginner" && item.exerciseType === "hold"));
});
