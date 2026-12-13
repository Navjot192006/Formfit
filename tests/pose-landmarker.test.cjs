"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

let createPoseLandmarkerLoader;
let drawPose;
let setCanvas;
let setCtx;
test.before(async () => {
    ({ createPoseLandmarkerLoader } = await import("../core/poseLandmarkerLoader.js"));
    ({ drawPose } = await import("../core/drawPose.js"));
    ({ setCanvas, setCtx } = await import("../state.js"));
});

test("loader shares one initialization promise and disposes the landmarker once", async () => {
    let wasmLoads = 0;
    let modelLoads = 0;
    let closes = 0;
    const landmark = { close() { closes += 1; } };
    const loader = createPoseLandmarkerLoader({
        FilesetResolver: { async forVisionTasks() { wasmLoads += 1; return {}; } },
        PoseLandmarker: { async createFromOptions() { modelLoads += 1; return landmark; } },
        wasmRoot: "wasm", modelAssetPath: "model", timeoutMs: 100
    });
    const [first, second] = await Promise.all([loader.load(), loader.load()]);
    assert.equal(first, landmark);
    assert.equal(second, landmark);
    assert.equal(wasmLoads, 1);
    assert.equal(modelLoads, 1);
    loader.dispose();
    assert.equal(closes, 1);
    assert.equal(loader.instance, null);
});

test("loader reports model failures and permits a later retry", async () => {
    let calls = 0;
    const landmark = {};
    const loader = createPoseLandmarkerLoader({
        FilesetResolver: { async forVisionTasks() { return {}; } },
        PoseLandmarker: { async createFromOptions() { calls += 1; if (calls === 1) throw new Error("cdn unavailable"); return landmark; } },
        wasmRoot: "wasm", modelAssetPath: "model", timeoutMs: 100
    });
    await assert.rejects(loader.load(), /cdn unavailable/);
    assert.equal(await loader.load(), landmark);
});

test("loader times out and closes a late model instead of leaking it", async () => {
    let closes = 0;
    const loader = createPoseLandmarkerLoader({
        FilesetResolver: { async forVisionTasks() { return {}; } },
        PoseLandmarker: { async createFromOptions() {
            await new Promise((resolve) => setTimeout(resolve, 25));
            return { close() { closes += 1; } };
        } },
        wasmRoot: "wasm", modelAssetPath: "model", timeoutMs: 5
    });
    await assert.rejects(loader.load(), /timed out/);
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(closes, 1);
});

test("disposing during model creation closes the late resource", async () => {
    let closes = 0;
    const loader = createPoseLandmarkerLoader({
        FilesetResolver: { async forVisionTasks() { return {}; } },
        PoseLandmarker: { async createFromOptions() {
            await new Promise((resolve) => setTimeout(resolve, 10));
            return { close() { closes += 1; } };
        } },
        wasmRoot: "wasm", modelAssetPath: "model", timeoutMs: 100
    });
    const pending = loader.load();
    loader.dispose();
    await assert.rejects(pending, /disposed/);
    assert.equal(closes, 1);
    assert.equal(loader.instance, null);
});

test("pose overlay skips missing and low-visibility landmarks safely", () => {
    const calls = { lines: 0, dots: 0, clears: 0 };
    const ctx = {
        clearRect() { calls.clears += 1; }, save() {}, restore() {},
        beginPath() {}, moveTo() {}, lineTo() { calls.lines += 1; }, stroke() {},
        arc() { calls.dots += 1; }, fill() {}
    };
    setCanvas({ width: 640, height: 480 });
    setCtx(ctx);
    const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 1 }));
    points[11] = null;
    points[12].visibility = 0.1;
    assert.doesNotThrow(() => drawPose(points));
    assert.equal(calls.clears, 1);
    assert.ok(calls.lines < 25);
    assert.equal(calls.dots, 31);
    setCanvas(null);
    setCtx(null);
});
