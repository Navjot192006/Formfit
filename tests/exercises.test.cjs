"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

let pushUp;
let lunge;
let deadlift;
let shoulderPress;
let plank;
let shared;
let dispatcher;
let metrics;
let calculateAngle;
let detectSquatReps;
let detectBicepCurlReps;

test.before(async () => {
    [pushUp, lunge, deadlift, shoulderPress, plank, shared, dispatcher, metrics, calculateAngle, detectSquatReps, detectBicepCurlReps] = await Promise.all([
        import("../detection/exercises/pushUp.js"),
        import("../detection/exercises/lunge.js"),
        import("../detection/exercises/deadlift.js"),
        import("../detection/exercises/shoulderPress.js"),
        import("../detection/exercises/plank.js"),
        import("../detection/exercises/shared.js"),
        import("../detection/exercises/index.js"),
        import("../exercise-metrics.js"),
        import("../geometry/calculateAngle.js").then((module) => module.calculateAngle),
        import("../detection/detectSquatReps.js").then((module) => module.detectSquatReps),
        import("../detection/detectBicepCurlReps.js").then((module) => module.detectBicepCurlReps)
    ]);
});

function frame(time, values = {}, options = {}) {
    const visibility = options.visible === false ? 0.1 : 0.95;
    const landmarks = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility }));
    for (const side of [
        { side: "left", shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 },
        { side: "right", shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 }
    ]) {
        landmarks[side.shoulder] = { x: 0.4, y: 0.3, visibility };
        landmarks[side.elbow] = options.overhead
            ? { x: 0.47, y: 0.20, visibility }
            : { x: 0.5, y: 0.42, visibility };
        landmarks[side.wrist] = options.overhead
            ? { x: 0.41, y: 0.12, visibility }
            : { x: 0.54, y: 0.50, visibility };
        landmarks[side.hip] = { x: 0.6, y: 0.35, visibility };
        landmarks[side.knee] = { x: 0.7, y: 0.42, visibility };
        landmarks[side.ankle] = { x: 0.8, y: 0.4, visibility };
    }
    if (options.aligned === false) {
        landmarks[23].y = 0.8;
        landmarks[24].y = 0.8;
    }
    if (options.hinge === true) {
        landmarks[11].x = landmarks[12].x = 0.4;
        landmarks[11].y = landmarks[12].y = 0.25;
        landmarks[23].x = landmarks[24].x = 0.6;
        landmarks[23].y = landmarks[24].y = 0.5;
    }
    if (Number.isFinite(options.torsoInclination)) {
        const hipY = Number.isFinite(options.hipY) ? options.hipY : 0.62;
        for (const [shoulder, hip] of [[11, 23], [12, 24]]) {
            landmarks[hip] = { x: 0.6, y: hipY, visibility };
            landmarks[shoulder] = {
                x: 0.6 + Math.tan(options.torsoInclination * Math.PI / 180) * 0.25,
                y: hipY - 0.25,
                visibility
            };
        }
    }
    if (options.frontView === true) {
        landmarks[11].x = 0.25;
        landmarks[12].x = 0.75;
        landmarks[23].x = 0.3;
        landmarks[24].x = 0.7;
    }
    return {
        time,
        landmarks,
        angles: {
            leftElbow: values.elbow ?? 175,
            rightElbow: values.rightElbow ?? values.elbow ?? 175,
            leftKnee: values.knee ?? 175,
            rightKnee: values.rightKnee ?? values.knee ?? 175,
            leftHip: values.hip ?? 170,
            rightHip: values.rightHip ?? values.hip ?? 170
        }
    };
}

function samples(values, start = 0, step = 0.2) {
    return values.map((value, index) => frame(start + index * step, value.values || value, value.options || {}));
}

function pushUpLandmarkFrame(time, elbowDegrees, visible = true) {
    const visibility = visible ? 0.96 : 0.1;
    const landmarks = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility }));
    const sides = [
        { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, sign: -1 },
        { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, sign: 1 }
    ];
    for (const side of sides) {
        const xOffset = side.sign * 0.004;
        const shoulder = { x: 0.3 + xOffset, y: 0.4, visibility };
        const elbow = { x: 0.4 + xOffset, y: 0.4, visibility };
        const wristDirection = (180 - elbowDegrees) * Math.PI / 180;
        const wrist = {
            x: elbow.x + 0.12 * Math.cos(wristDirection),
            y: elbow.y + 0.12 * Math.sin(wristDirection),
            visibility
        };
        const hip = { x: 0.6 + xOffset, y: 0.405, visibility };
        const knee = { x: 0.72 + xOffset, y: 0.413, visibility };
        const ankle = { x: 0.86 + xOffset, y: 0.42, visibility };
        Object.assign(landmarks, {
            [side.shoulder]: shoulder,
            [side.elbow]: elbow,
            [side.wrist]: wrist,
            [side.hip]: hip,
            [side.knee]: knee,
            [side.ankle]: ankle
        });
    }
    const angles = {};
    for (const side of sides) {
        angles[`${side.sign < 0 ? "left" : "right"}Elbow`] = calculateAngle(
            landmarks[side.shoulder], landmarks[side.elbow], landmarks[side.wrist]
        );
    }
    return { time, landmarks, angles };
}

function pushUpLandmarkSequence({ step, reps = 1, descentSeconds = 0.6, ascentSeconds = 0.7 }) {
    const frames = [];
    let time = 0;
    const hold = (angle, seconds) => {
        const count = Math.max(2, Math.round(seconds / step));
        for (let index = 0; index < count; index++) {
            frames.push(pushUpLandmarkFrame(time, angle));
            time += step;
        }
    };
    const ramp = (from, to, seconds) => {
        const count = Math.max(3, Math.round(seconds / step));
        for (let index = 1; index <= count; index++) {
            frames.push(pushUpLandmarkFrame(time, from + (to - from) * index / count));
            time += step;
        }
    };
    hold(170, 0.28);
    for (let rep = 0; rep < reps; rep++) {
        ramp(170, 92, descentSeconds);
        hold(92, 0.16);
        ramp(92, 170, ascentSeconds);
        hold(170, 0.28);
    }
    return frames;
}

test("landmark, visibility and exercise dispatcher guards", () => {
    assert.equal(calculateAngle({ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }), 90);
    assert.equal(calculateAngle(null, { x: 0, y: 1 }, { x: 1, y: 1 }), null);
    assert.equal(shared.confidence(frame(0, {}, { visible: false }), [11, 13, 15]), 0);
    assert.equal(pushUp.assessPushUpFrame(frame(0, {}, { visible: false })).valid, false);
    assert.equal(lunge.assessLungeFrame(frame(0, { knee: 120, rightKnee: 120 })).phase, "side-unclear");
    assert.equal(deadlift.assessDeadliftFrame(frame(0)).valid, true);
    assert.equal(shoulderPress.assessShoulderPressFrame(frame(0)).valid, true);
    assert.equal(plank.assessPlankFrame(frame(0)).valid, true);
    assert.deepEqual(Object.keys(dispatcher.EXPANDED_EXERCISES).sort(), ["deadlift", "lunge", "plank", "push-up", "shoulder-press"]);
});

test("legacy squat and curl detectors safely reject empty or untracked sessions", () => {
    const untracked = Array.from({ length: 15 }, (_, index) => frame(index / 30, {}, { visible: false }));
    assert.deepEqual(detectSquatReps([]), []);
    assert.deepEqual(detectSquatReps(untracked), []);
    assert.deepEqual(detectBicepCurlReps([]), []);
    assert.deepEqual(detectBicepCurlReps(untracked), []);
});

test("legacy squat and curl detectors count a complete synthetic movement cycle", () => {
    const squatHip = [0.40, 0.40, 0.40, 0.40, 0.40, 0.40, 0.40, 0.40,
        0.44, 0.49, 0.54, 0.57, 0.56, 0.52, 0.47, 0.42, 0.40, 0.40];
    const squatFrames = squatHip.map((hipY, index) => {
        const landmarks = frame(index * 0.1).landmarks;
        for (const hip of [23, 24]) landmarks[hip] = { ...landmarks[hip], y: hipY };
        return { time: index * 0.1, frame: index, landmarks, angles: { leftKnee: hipY > 0.52 ? 105 : 170, rightKnee: hipY > 0.52 ? 105 : 170 } };
    });
    const curlAngles = [170, 170, 165, 145, 120, 90, 60, 55, 65, 90, 125, 155, 170, 170];
    const curlFrames = curlAngles.map((angle, index) => ({
        ...frame(index * 0.1, { elbow: angle }),
        frame: index
    }));
    const originalLog = console.log;
    const originalWarn = console.warn;
    try {
        console.log = () => {};
        console.warn = () => {};
        assert.equal(detectSquatReps(squatFrames).length, 1);
        assert.equal(detectBicepCurlReps(curlFrames).length, 1);
    } finally {
        console.log = originalLog;
        console.warn = originalWarn;
    }
});

test("push-up detects a complete aligned cycle and rejects partial or tracking-broken cycles", () => {
    const sequence = samples([
        { elbow: 170 }, { elbow: 170 }, { elbow: 120 }, { elbow: 120 },
        { elbow: 95 }, { elbow: 95 }, { elbow: 95 }, { elbow: 140 },
        { elbow: 140 }, { elbow: 170 }, { elbow: 170 }
    ]);
    const reps = pushUp.detectPushUpReps(sequence);
    assert.equal(reps.length, 1);
    assert.equal(reps[0].repNumber, 1);
    assert.equal(reps[0].formScore, null);
    assert.ok(reps[0].metrics.elbowAngleRange > 50);
    assert.ok(reps[0].metrics.trackingConfidence > 50);
    assert.ok(reps[0].feedback.some((message) => /body line/i.test(message)));
    assert.equal(pushUp.detectPushUpReps(sequence.slice(0, 8)).length, 0);
    const broken = [...sequence.slice(0, 6), frame(1.8, { elbow: 170 }, { visible: false }), ...sequence.slice(7)];
    assert.equal(pushUp.detectPushUpReps(broken).length, 0);
    const poorLine = sequence.map((item) => ({ ...item, landmarks: item.landmarks.map((point) => ({ ...point })) }));
    poorLine.forEach((item) => { item.landmarks[23].y = item.landmarks[24].y = 0.8; });
    const poorLineRep = pushUp.detectPushUpReps(poorLine);
    assert.equal(poorLineRep.length, 1);
    assert.ok(poorLineRep[0].metrics.maxBodyLineDeviation > 0.2);
});

test("push-up counts complete geometric landmark cycles at 25 and 30 FPS across controlled tempos", () => {
    for (const settings of [
        { step: 1 / 25, reps: 2, descentSeconds: 0.6, ascentSeconds: 0.7 },
        { step: 1 / 30, reps: 1, descentSeconds: 1.1, ascentSeconds: 1.2 }
    ]) {
        const frames = pushUpLandmarkSequence(settings);
        const result = dispatcher.analyzeExpandedExercise("push-up", frames, {
            sessionDuration: frames.at(-1).time,
            finalized: true
        });
        assert.equal(result.summary.repCount, settings.reps);
        assert.equal(result.summary.details.completedReps, settings.reps);
        assert.ok(result.summary.details.meanElbowAngleRange > 65);
        assert.ok(result.summary.details.meanTrackingConfidence >= 90);
        assert.ok(result.reps.every((rep) => rep.formScore === null));
    }
});

test("push-up does not count a top hold or a cycle interrupted by missing landmarks", () => {
    const topHold = Array.from({ length: 90 }, (_, index) => pushUpLandmarkFrame(index / 30, 170));
    assert.equal(pushUp.detectPushUpReps(topHold).length, 0);

    const interrupted = pushUpLandmarkSequence({ step: 1 / 30, reps: 1 });
    const lossIndex = Math.floor(interrupted.length / 2);
    interrupted[lossIndex] = pushUpLandmarkFrame(interrupted[lossIndex].time, 120, false);
    assert.equal(pushUp.detectPushUpReps(interrupted).length, 0);
});

test("lunge detects left and right returns and rejects ambiguous or incomplete cycles", () => {
    const oneSide = (side, start) => {
        const vals = side === "left"
            ? [{ knee: 165, rightKnee: 165 }, { knee: 165, rightKnee: 165 }, { knee: 120, rightKnee: 165 }, { knee: 120, rightKnee: 165 }, { knee: 110, rightKnee: 165 }, { knee: 108, rightKnee: 165 }, { knee: 108, rightKnee: 165 }, { knee: 140, rightKnee: 165 }, { knee: 150, rightKnee: 165 }, { knee: 165, rightKnee: 165 }]
            : [{ knee: 165, rightKnee: 165 }, { knee: 165, rightKnee: 165 }, { knee: 165, rightKnee: 120 }, { knee: 165, rightKnee: 120 }, { knee: 165, rightKnee: 110 }, { knee: 165, rightKnee: 108 }, { knee: 165, rightKnee: 108 }, { knee: 165, rightKnee: 140 }, { knee: 165, rightKnee: 150 }, { knee: 165, rightKnee: 165 }];
        return samples(vals, start);
    };
    const sequence = [...oneSide("left", 0), ...oneSide("right", 2.0)];
    const reps = lunge.detectLungeReps(sequence);
    assert.equal(reps.length, 2);
    assert.deepEqual(reps.map((item) => item.side), ["left", "right"]);
    assert.ok(reps[0].metrics.frontKneeAngleAtStart > reps[0].metrics.frontKneeAngleAtBottom);
    assert.equal(lunge.detectLungeReps(sequence.slice(0, 6)).length, 0);
    assert.equal(lunge.detectLungeReps(samples(Array.from({ length: 10 }, () => ({ knee: 120, rightKnee: 120 })))).length, 0);
});

test("deadlift counts confirmed lift, lockout, lowering and return; rejects partial cycles", () => {
    const values = [
        { hip: 120, knee: 135, torso: 45, y: 0.62 }, { hip: 120, knee: 135, torso: 45, y: 0.62 },
        { hip: 120, knee: 135, torso: 45, y: 0.62 }, { hip: 132, knee: 140, torso: 40, y: 0.58 },
        { hip: 145, knee: 150, torso: 32, y: 0.53 }, { hip: 155, knee: 160, torso: 22, y: 0.48 },
        { hip: 165, knee: 170, torso: 10, y: 0.43 }, { hip: 165, knee: 170, torso: 10, y: 0.42 },
        { hip: 165, knee: 170, torso: 10, y: 0.42 }, { hip: 150, knee: 165, torso: 20, y: 0.47 },
        { hip: 135, knee: 150, torso: 30, y: 0.53 }, { hip: 125, knee: 140, torso: 38, y: 0.58 },
        { hip: 120, knee: 135, torso: 45, y: 0.62 }, { hip: 120, knee: 135, torso: 45, y: 0.62 },
        { hip: 120, knee: 135, torso: 45, y: 0.62 }, { hip: 120, knee: 135, torso: 45, y: 0.62 }
    ];
    const makeCycle = (start) => samples(values.map(({ hip, knee, torso, y }) => ({
        values: { hip, knee }, options: { torsoInclination: torso, hipY: y }
    })), start, 0.25);
    const sequence = makeCycle(0);
    const reps = deadlift.detectDeadliftReps(sequence);
    assert.equal(reps.length, 1);
    assert.ok(reps[0].metrics.liftingDurationSeconds > 0);
    assert.ok(reps[0].metrics.loweringDurationSeconds > 0);
    assert.ok(reps[0].metrics.pauseDurationSeconds > 0.1);
    assert.notEqual(reps[0].metrics.startKneeAngle, null);
    assert.ok(reps[0].duration >= reps[0].metrics.liftingDurationSeconds + reps[0].metrics.loweringDurationSeconds);
    assert.equal(deadlift.detectDeadliftReps(sequence.slice(0, 8)).length, 0);
    assert.equal(deadlift.detectDeadliftReps([...sequence, ...makeCycle(4)]).length, 2);
    const outlier = sequence.map((item, index) => index === 3
        ? { ...item, angles: { ...item.angles, leftHip: 15, rightHip: 15 } } : item);
    assert.equal(deadlift.detectDeadliftReps(outlier).length, 1);

    const standingApproach = samples([
        { values: { hip: 170, knee: 175 }, options: { torsoInclination: 5, hipY: 0.42 } },
        { values: { hip: 150, knee: 160 }, options: { torsoInclination: 22, hipY: 0.52 } },
        ...values.map(({ hip, knee, torso, y }) => ({ values: { hip, knee }, options: { torsoInclination: torso, hipY: y } }))
    ], 0, 0.25);
    assert.equal(deadlift.detectDeadliftReps(standingApproach).length, 1);

    const oneVisibleGap = sequence.map((item, index) => index === 6
        ? frame(item.time, {}, { visible: false }) : item);
    assert.equal(deadlift.detectDeadliftReps(oneVisibleGap).length, 1);
    const longGap = sequence.map((item, index) => index >= 5 && index <= 9
        ? frame(item.time, {}, { visible: false }) : item);
    assert.equal(deadlift.detectDeadliftReps(longGap).length, 0);
    assert.ok(reps[0].feedback.some((message) => /not measure spinal curvature/i.test(message)));
});

test("deadlift view advisory is explicit and does not claim a calibrated camera classifier", () => {
    const sideView = Array.from({ length: 8 }, (_, index) => frame(index * 0.2, {}, { torsoInclination: 35, hipY: 0.6 }));
    assert.equal(deadlift.assessDeadliftView(sideView).status, "side-profile-likely");
    const frontView = Array.from({ length: 8 }, (_, index) => frame(index * 0.2, {}, { torsoInclination: 35, hipY: 0.6, frontView: true }));
    assert.equal(deadlift.assessDeadliftView(frontView).status, "front-or-diagonal-possible");
    assert.equal(deadlift.assessDeadliftView(sideView.slice(0, 3)).status, "view-unavailable");
    const analysis = dispatcher.analyzeExpandedExercise("deadlift", sideView, { sessionDuration: 1 });
    assert.equal(analysis.summary.details.cameraViewStatus, "side-profile-likely");
});

test("deadlift frame reports hip, knee and torso angles from visible 2D landmarks", () => {
    const measured = frame(0);
    delete measured.angles;
    for (const [shoulder, hip, knee, ankle] of [[11, 23, 25, 27], [12, 24, 26, 28]]) {
        measured.landmarks[shoulder] = { x: 0.5, y: 0.2, visibility: 0.95 };
        measured.landmarks[hip] = { x: 0.5, y: 0.5, visibility: 0.95 };
        measured.landmarks[knee] = { x: 0.8, y: 0.5, visibility: 0.95 };
        measured.landmarks[ankle] = { x: 0.8, y: 0.8, visibility: 0.95 };
    }
    const result = deadlift.assessDeadliftFrame(measured);
    assert.equal(result.hipAngle, 90);
    assert.equal(result.kneeAngle, 90);
    assert.equal(result.torsoInclination, 0);
    assert.match(result.feedback, /does not measure spinal curvature/i);
});

test("shoulder press requires overhead reach, records both sides, and rejects partial cycles", () => {
    const sequence = [
        frame(0, { elbow: 110 }), frame(0.2, { elbow: 110 }),
        frame(0.4, { elbow: 145 }, { overhead: true }), frame(0.6, { elbow: 160 }, { overhead: true }),
        frame(0.8, { elbow: 165 }, { overhead: true }), frame(1.0, { elbow: 165 }, { overhead: true }),
        frame(1.2, { elbow: 145 }), frame(1.4, { elbow: 120 }), frame(1.6, { elbow: 120 }), frame(1.8, { elbow: 110 })
    ];
    const reps = shoulderPress.detectShoulderPressReps(sequence);
    assert.equal(reps.length, 1);
    assert.ok(reps[0].metrics.leftTopElbowAngle > 150);
    assert.ok(reps[0].metrics.rightTopElbowAngle > 150);
    assert.ok(reps[0].metrics.pressingDurationSeconds > 0);
    assert.equal(shoulderPress.detectShoulderPressReps(sequence.slice(0, 5)).length, 0);
    const noOverhead = sequence.map((item) => ({ ...item, landmarks: item.landmarks.map((point) => ({ ...point })) }));
    noOverhead.forEach((item) => { item.landmarks[15].y = item.landmarks[11].y + 0.1; item.landmarks[16].y = item.landmarks[12].y + 0.1; });
    assert.equal(shoulderPress.detectShoulderPressReps(noOverhead).length, 0);
});

test("plank separates valid hold time, session time, alignment, grace gaps and completion", () => {
    const sequence = [frame(0), frame(0.25), frame(0.5, {}, { visible: false }), frame(0.75), frame(1.0)];
    const live = plank.analyzePlankHold(sequence, { sessionDuration: 1, finalized: false });
    assert.equal(live.validSeconds, 0.5);
    assert.equal(live.bestSeconds, 0.5);
    assert.equal(live.sessionSeconds, 1);
    assert.equal(live.trackingInterruptions, 0);
    assert.equal(live.status, "valid-hold");
    assert.equal(plank.analyzePlankHold(sequence, { sessionDuration: 1, finalized: true }).status, "hold-completed");

    const longGap = [frame(0), frame(0.25), frame(1.1, {}, { visible: false }), frame(1.5), frame(1.75)];
    const interrupted = plank.analyzePlankHold(longGap, { sessionDuration: 1.75 });
    assert.equal(interrupted.trackingInterruptions, 1);
    assert.equal(interrupted.status, "valid-hold");

    const poorAlignment = [frame(0, {}, { aligned: false }), frame(0.3, {}, { aligned: false })];
    assert.equal(plank.analyzePlankHold(poorAlignment).validSeconds, 0);
    assert.equal(plank.analyzePlankHold(poorAlignment).status, "position-adjustment");
});

test("expanded-exercise dispatcher returns separate plank summary and rep measurements", () => {
    const pushFrames = samples([
        { elbow: 170 }, { elbow: 170 }, { elbow: 120 }, { elbow: 120 }, { elbow: 95 },
        { elbow: 95 }, { elbow: 95 }, { elbow: 140 }, { elbow: 140 }, { elbow: 170 }, { elbow: 170 }
    ]);
    const result = dispatcher.analyzeExpandedExercise("push-up", pushFrames, { sessionDuration: 2 });
    assert.equal(result.mode, "reps");
    assert.equal(result.summary.repCount, 1);
    assert.equal(result.summary.details.completedReps, 1);
    const hold = dispatcher.analyzeExpandedExercise("plank", [frame(0), frame(0.25), frame(0.5)], { sessionDuration: 0.5, finalized: true });
    assert.equal(hold.mode, "hold");
    assert.deepEqual(hold.reps, []);
    assert.equal(hold.summary.details.sessionSeconds, 0.5);
    assert.throws(() => dispatcher.analyzeExpandedExercise("squat", []), /Unsupported/);
});

test("saved measurement labels preserve real values and identify unavailable metrics", () => {
    const workout = metrics.getExerciseWorkoutMeasurements("push-up", { completedReps: 2, meanElbowAngleRange: 70 });
    assert.equal(workout.find((item) => item.key === "completedReps").display, "2");
    assert.equal(workout.find((item) => item.key === "meanTrackingConfidence").display, "Not measured");
    const deadlift = metrics.getExerciseRepMeasurements("deadlift", { metrics: { minimumKneeAngle: 92 } });
    assert.equal(deadlift.find((item) => item.key === "minimumKneeAngle").display, "92.0°");
    assert.equal(deadlift.find((item) => item.key === "pauseDurationSeconds").display, "Not measured");
    const summary = metrics.getExerciseWorkoutMeasurements("deadlift", {
        meanPauseDuration: 0.3,
        meanTrackingConfidence: 92,
        cameraViewStatus: "side-profile-likely"
    });
    assert.equal(summary.find((item) => item.key === "meanPauseDuration").display, "0.30 s");
    assert.equal(summary.find((item) => item.key === "cameraViewStatus").display, "Side profile likely (rough 2D estimate)");
    assert.equal(summary.find((item) => item.key === "meanTrackingConfidence").label, "Mean landmark visibility score");
    assert.equal(metrics.getExerciseRepMeasurements("plank", {}).length, 0);
});
