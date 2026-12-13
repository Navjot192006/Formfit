"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

let createActionGate;
let smoothLandmarks;
let resetSmoothing;
test.before(async () => {
    ({ createActionGate } = await import("../core/actionGate.js"));
    ({ smoothLandmarks, resetSmoothing } = await import("../landmarks/smoothLandmarks.js"));
});

test("live start gate ignores overlapping starts and locks until the session resets", async () => {
    const gate = createActionGate({ lockAfterSuccess: true });
    let starts = 0;
    let release;
    const first = gate.run(async () => {
        starts += 1;
        await new Promise((resolve) => { release = resolve; });
        return true;
    });
    const duplicate = await gate.run(async () => { starts += 1; });
    assert.deepEqual(duplicate, { ignored: true });
    assert.equal(starts, 1);
    release();
    assert.deepEqual(await first, { ignored: false, value: true });
    assert.equal(gate.completed, true);
    assert.deepEqual(await gate.run(async () => { starts += 1; }), { ignored: true });
    gate.reset();
    assert.deepEqual(await gate.run(async () => { starts += 1; return true; }), { ignored: false, value: true });
    assert.equal(starts, 2);
});

test("save gate permits retry after a failed save and prevents duplicate successful saves", async () => {
    const gate = createActionGate({ lockAfterSuccess: true });
    let saves = 0;
    const failure = await gate.run(async () => { saves += 1; return false; });
    assert.equal(failure.value, false);
    assert.equal(gate.completed, false);
    await gate.run(async () => { saves += 1; return true; });
    assert.equal(gate.completed, true);
    assert.deepEqual(await gate.run(async () => { saves += 1; }), { ignored: true });
    assert.equal(saves, 2);
    gate.reset();
    assert.equal(gate.completed, false);
});

test("action gate releases its lock after thrown errors", async () => {
    const gate = createActionGate();
    await assert.rejects(gate.run(async () => { throw new Error("save failed"); }), /save failed/);
    assert.equal(gate.running, false);
    assert.equal(await gate.run(async () => "retry").then(({ value }) => value), "retry");
});

test("tracking recovery resets temporal smoothing so it cannot reuse pre-loss landmarks", () => {
    resetSmoothing();
    const first = smoothLandmarks([{ x: 0, y: 0, z: 0, visibility: 1 }]);
    const interpolated = smoothLandmarks([{ x: 1, y: 1, z: 1, visibility: 1 }]);
    assert.notEqual(interpolated[0].x, 1);
    resetSmoothing();
    const recovered = smoothLandmarks([{ x: 1, y: 1, z: 1, visibility: 1 }]);
    assert.equal(recovered[0].x, 1);
    assert.equal(first[0].x, 0);
});
