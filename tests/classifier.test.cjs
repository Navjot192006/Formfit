const assert = require("node:assert/strict");
const test = require("node:test");

let classifier;
let metrics;
test.before(async () => {
    [classifier, metrics] = await Promise.all([
        import("../detection/classifyExercise.js"),
        import("../detection/classifierMetrics.js")
    ]);
});

function pose(time, values = {}, options = {}) {
    const visibility = options.missing ? 0.1 : 0.98;
    const landmarks = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility }));
    const horizontal = options.horizontal === true;
    const shoulderY = horizontal ? 0.48 : 0.2;
    const hipY = (horizontal ? 0.52 : 0.46) + (values.hipY || 0);
    const ankleY = horizontal ? 0.54 : 0.9;
    const shoulderX = horizontal ? 0.22 : 0.5;
    const hipX = horizontal ? 0.5 : 0.5;
    const ankleX = horizontal ? 0.82 : 0.5;
    for (const side of [
        { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, sign: -1 },
        { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, sign: 1 }
    ]) {
        const dx = side.sign * 0.015;
        const bentTorsoDx = Math.tan((options.torsoTilt || 0) * Math.PI / 180) * (hipY - shoulderY);
        landmarks[side.shoulder] = { x: shoulderX + dx + bentTorsoDx, y: shoulderY, visibility };
        landmarks[side.elbow] = options.overhead
            ? { x: shoulderX + dx + 0.02, y: shoulderY - 0.1, visibility }
            : { x: shoulderX + dx + 0.04, y: shoulderY + 0.16, visibility };
        landmarks[side.wrist] = options.overhead
            ? { x: shoulderX + dx + 0.03, y: shoulderY - 0.18, visibility }
            : { x: shoulderX + dx + 0.08, y: shoulderY + 0.34, visibility };
        landmarks[side.hip] = { x: hipX + dx, y: hipY, visibility };
        landmarks[side.knee] = { x: hipX + dx + (horizontal ? 0.12 : 0), y: horizontal ? 0.53 : 0.66, visibility };
        landmarks[side.ankle] = { x: ankleX + dx, y: ankleY, visibility };
    }
    return {
        time,
        landmarks,
        angles: {
            leftElbow: values.leftElbow ?? values.elbow ?? 165,
            rightElbow: values.rightElbow ?? values.elbow ?? 165,
            leftKnee: values.leftKnee ?? values.knee ?? 170,
            rightKnee: values.rightKnee ?? values.knee ?? 170,
            leftHip: values.leftHip ?? values.hip ?? 165,
            rightHip: values.rightHip ?? values.hip ?? 165,
            leftShoulder: values.leftShoulder ?? values.shoulder ?? 45,
            rightShoulder: values.rightShoulder ?? values.shoulder ?? 45
        }
    };
}

function sequence(values, { start = 0, step = 0.2, options = {} } = {}) {
    return values.map((value, index) => pose(start + index * step, value, { ...options, ...(value.options || {}) }));
}

const cycles = (start, step, makeFrame) => Array.from({ length: 21 }, (_, index) =>
    makeFrame(start + index * step, index <= 5 ? "up" : index <= 10 ? "down" : index <= 15 ? "bottom" : "up-return", index)
);

test("temporal recognizer suggests all seven exercise analyzers without fake confidence", () => {
    const phases = [170, 160, 140, 115, 95, 95, 115, 140, 160, 170, 170];
    const squat = sequence(phases.map((knee) => ({ knee, hip: knee - 5, hipY: knee < 130 ? 0.12 : 0 })));
    const deadlift = sequence(phases.map((hip, index) => ({ hip: hip - 5, knee: index >= 3 && index <= 6 ? 155 : 170, options: { torsoTilt: index >= 3 && index <= 6 ? 42 : 8 } })));
    const curl = sequence([165, 165, 145, 115, 80, 55, 55, 80, 115, 145, 165].map((elbow) => ({ elbow, shoulder: 45 })));
    const press = sequence([100, 100, 120, 145, 165, 175, 175, 150, 125, 100, 100].map((elbow, index) => ({
        elbow, shoulder: [150, 160, 165, 165, 165, 165, 165, 160, 150, 100, 100][index],
        options: { overhead: index >= 3 && index <= 7 }
    })));
    const pushUp = sequence([170, 170, 145, 120, 95, 90, 90, 115, 140, 165, 170].map((elbow) => ({ elbow })), { options: { horizontal: true } });
    const plank = sequence(Array.from({ length: 41 }, () => ({ elbow: 90 })), { step: 0.15, options: { horizontal: true } });
    const lunge = sequence([170, 170, 150, 125, 105, 100, 100, 120, 145, 165, 170].map((leftKnee) => ({ leftKnee, rightKnee: 170 })));

    const cases = [
        ["squat", squat], ["deadlift", deadlift], ["bicep-curl", curl], ["shoulder-press", press],
        ["push-up", pushUp], ["plank", plank], ["lunge", lunge]
    ];
    for (const [expected, frames] of cases) {
        const result = classifier.classifyExerciseSequence(frames);
        assert.equal(result.status, "candidate-needs-confirmation", `${expected}: ${JSON.stringify(result)}`);
        assert.equal(result.predictedExercise, expected);
        assert.equal(result.confidence, null);
        assert.equal(result.calibrated, false);
        assert.ok(result.candidates[0].evidence.length > 0);
    }
});

test("a hip-dominant Deadlift pattern is not left ambiguous with Squat", () => {
    const hip = [178, 178, 150, 100, 55, 50, 50, 70, 110, 145, 175, 178, 178];
    const knee = [180, 180, 155, 120, 90, 84, 84, 100, 130, 160, 178, 180, 180];
    const torsoTilt = [1, 1, 20, 45, 58, 61, 61, 52, 38, 20, 4, 1, 1];
    const frames = sequence(hip.map((hipAngle, index) => ({
        hip: hipAngle,
        knee: knee[index],
        hipY: index >= 2 && index <= 9 ? 0.08 : 0,
        options: { torsoTilt: torsoTilt[index] }
    })));
    const result = classifier.classifyExerciseSequence(frames);
    assert.equal(result.status, "candidate-needs-confirmation", JSON.stringify(result));
    assert.equal(result.predictedExercise, "deadlift");
    assert.deepEqual(result.candidates.map((candidate) => candidate.exercise), ["deadlift"]);
    assert.ok(result.candidates[0].evidence.some((item) => /favors a hinge/i.test(item)));
    assert.equal(result.confidence, null);
});

test("recognizer refuses unclear, short, missing-pose and interrupted input", () => {
    const unclear = sequence(Array.from({ length: 21 }, () => ({ knee: 170, hip: 165, elbow: 165 })));
    assert.equal(classifier.classifyExerciseSequence(unclear).status, "unknown-exercise");
    assert.equal(classifier.classifyExerciseSequence(unclear.slice(0, 5)).status, "insufficient-input");
    const missing = sequence(Array.from({ length: 21 }, () => ({ knee: 170 })), { options: { missing: true } });
    assert.equal(classifier.classifyExerciseSequence(missing).status, "insufficient-body-visibility");
    const interrupted = [...unclear.slice(0, 10), ...unclear.slice(19).map((frame) => ({ ...frame, time: frame.time + 1.2 }))];
    assert.equal(classifier.classifyExerciseSequence(interrupted).status, "poor-quality-video");
});

test("recognizer handles slow, paused squat movement without requiring large per-frame jumps", () => {
    const slowDescent = Array.from({ length: 38 }, (_, index) => 170 - index * 2);
    const bottomPause = Array.from({ length: 8 }, () => 96);
    const slowAscent = Array.from({ length: 38 }, (_, index) => 96 + index * 2);
    const frames = sequence([...slowDescent, ...bottomPause, ...slowAscent].map((knee) => ({
        knee,
        hip: knee - 5,
        hipY: knee < 130 ? 0.12 : 0
    })), { step: 0.12 });
    const result = classifier.classifyExerciseSequence(frames);
    assert.equal(result.status, "candidate-needs-confirmation", JSON.stringify(result));
    assert.equal(result.predictedExercise, "squat");
    assert.equal(result.calibrated, false);
    assert.equal(result.confidence, null);
});

test("recognizer flags separate exercise phases instead of forcing one class", () => {
    const squat = cycles(0, 0.2, (time, phase, index) => {
        const knee = phase === "down" || phase === "bottom" ? 100 + (index % 3) : 170;
        return pose(time, { knee, hip: knee - 5, hipY: knee < 130 ? 0.12 : 0 });
    });
    const deadlift = cycles(4.2, 0.2, (time, phase, index) => {
        const hinge = phase === "down" || phase === "bottom";
        return pose(time, { hip: hinge ? 105 + index % 3 : 165, knee: hinge ? 155 : 170 }, { torsoTilt: hinge ? 40 : 8 });
    });
    const result = classifier.classifyExerciseSequence([...squat, ...deadlift]);
    assert.equal(result.status, "multiple-exercises-detected");
    assert.equal(result.confidence, null);
});

test("labelled pose export contains an explicit label and no raw video", () => {
    const frames = sequence([{ elbow: 165 }, { elbow: 120 }, { elbow: 70 }, { elbow: 165 }, { elbow: 165 }, { elbow: 165 }, { elbow: 120 }, { elbow: 70 }, { elbow: 165 }, { elbow: 165 }]);
    const sample = classifier.buildLabeledPoseSample(frames, "bicep-curl", {
        recordingId: "clip-1", groupId: "person-a", view: "side", lighting: "normal", cycleQuality: "complete"
    });
    assert.equal(sample.label, "bicep-curl");
    assert.equal(sample.groupId, "person-a");
    assert.equal(sample.view, "side");
    assert.equal(sample.frames[0].landmarks.length, 33);
    assert.equal(Object.hasOwn(sample, "video"), false);
    assert.throws(() => classifier.buildLabeledPoseSample(frames, "unsupported"), /label/i);
});

test("held-out metric calculation returns measured confusion, precision and recall", () => {
    const result = metrics.calculateClassifierMetrics([
        { actual: "squat", predicted: "squat" },
        { actual: "squat", predicted: "deadlift" },
        { actual: "unknown", predicted: "unknown" }
    ]);
    assert.equal(result.count, 3);
    assert.equal(result.accuracy, 2 / 3);
    assert.equal(result.perClass.squat.precision, 1);
    assert.equal(result.perClass.squat.recall, 0.5);
    assert.equal(result.confusionMatrix.squat.deadlift, 1);
});

test("validation metrics report per-class F1, uncertain predictions and analysis errors safely", () => {
    const result = metrics.calculateExerciseAnalysisMetrics([
        { sampleId: "a", actual: "squat", predicted: "squat", status: "candidate-needs-confirmation", expectedRepetitions: 4, predictedRepetitions: 3 },
        { sampleId: "b", actual: "squat", predicted: "deadlift", status: "candidate-needs-confirmation", expectedRepetitions: 5, predictedRepetitions: 7 },
        { sampleId: "c", actual: "plank", predicted: null, status: "insufficient-input", expectedHoldSeconds: 30, predictedHoldSeconds: null }
    ]);
    assert.equal(result.count, 3);
    assert.equal(result.accuracy, 1 / 3);
    assert.equal(result.perExercise.squat.precision, 1);
    assert.equal(result.perExercise.squat.recall, 0.5);
    assert.equal(result.perExercise.squat.f1, 2 / 3);
    assert.equal(result.confusionMatrix.plank.uncertain, 1);
    assert.deepEqual(result.repetitionCountError, { count: 2, meanAbsoluteError: 1.5 });
    assert.deepEqual(result.plankHoldDurationErrorSeconds, { count: 0, meanAbsoluteError: null });
    assert.equal(result.incorrectOrUncertain.length, 3);
    assert.equal(result.incorrectOrUncertain[0].uncertain, true);
    assert.equal(result.incorrectOrUncertain[2].uncertain, true);
});

test("validation metrics handle missing and invalid predictions as uncertain and empty data as unscored", () => {
    const empty = metrics.calculateExerciseAnalysisMetrics([]);
    assert.equal(empty.accuracy, null);
    assert.equal(empty.count, 0);
    assert.equal(empty.perExercise.squat.precision, null);
    assert.equal(empty.repetitionCountError.meanAbsoluteError, null);

    const result = metrics.calculateExerciseAnalysisMetrics([
        { sampleId: "missing", actual: "plank", status: "unknown-exercise", expectedHoldSeconds: 10 },
        { sampleId: "bad", actual: "push-up", predicted: "not-an-exercise", status: "invalid", expectedRepetitions: 2 }
    ]);
    assert.equal(result.accuracy, 0);
    assert.equal(result.confusionMatrix.plank.uncertain, 1);
    assert.equal(result.confusionMatrix["push-up"].uncertain, 1);
});

test("validation manifest rejects invalid metadata and accepts an empty template", () => {
    assert.deepEqual(metrics.validateRecognitionDataset({ schemaVersion: 1, datasetName: "", samples: [] }).samples, []);
    const validSample = {
        sampleId: "clip-1", label: "squat", groupId: "participant-a", source: "upload",
        cameraAngle: "side", conditions: { lighting: "normal", note: "Full body visible" },
        expected: { repetitions: 3 },
        frames: [{ time: 0, landmarks: Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.9 })) }]
    };
    assert.equal(metrics.validateRecognitionDataset({ schemaVersion: 1, samples: [validSample] }).samples.length, 1);
    for (const sample of [
        { ...validSample, label: "not-supported" },
        { ...validSample, groupId: " " },
        { ...validSample, cameraAngle: "ceiling" },
        { ...validSample, expected: { repetitions: -1 } },
        { ...validSample, expected: { repetitions: 1.5 } },
        { ...validSample, frames: [] },
        { ...validSample, videoFile: "../private.mp4" },
        { ...validSample, label: "plank", expected: { repetitions: 2 } }
    ]) {
        assert.throws(() => metrics.validateRecognitionDataset({ schemaVersion: 1, samples: [sample] }));
    }
    assert.throws(() => metrics.validateRecognitionDataset({ schemaVersion: 2, samples: [] }));
});
