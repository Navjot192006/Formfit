import { angle, armElevation, confidence, makeRep, point, SIDES, timeOf, hasTrackingGap, mean, pushSmoothed } from "./shared.js";

// Camera-space thresholds for cycle detection; these are not universal training standards.
export const SHOULDER_PRESS_THRESHOLDS = Object.freeze({
    minVisibility: 0.55,
    bottomElbow: 132,
    pressStart: 140,
    topElbow: 150,
    bottomReturn: 132,
    overheadMargin: 0.025,
    minArmElevation: 40,
    asymmetryDegrees: 18,
    minDuration: 0.45,
    maxDuration: 30,
    maxFrameGap: 0.75,
    topConfirmFrames: 2
});

function samplesFor(frame) {
    return SIDES.map((def) => {
        const quality = confidence(frame, [def.hip, def.shoulder, def.elbow, def.wrist], SHOULDER_PRESS_THRESHOLDS.minVisibility);
        const shoulder = point(frame, def.shoulder);
        const wrist = point(frame, def.wrist);
        const elevation = armElevation(frame, def.side);
        return {
            side: def.side,
            elbow: angle(frame, def.side, "elbow"),
            shoulderAngle: angle(frame, def.side, "shoulder"),
            armElevation: elevation,
            overhead: Boolean(shoulder && wrist && wrist.y < shoulder.y - SHOULDER_PRESS_THRESHOLDS.overheadMargin &&
                Number.isFinite(elevation) && elevation >= SHOULDER_PRESS_THRESHOLDS.minArmElevation),
            quality
        };
    }).filter((item) => item.quality > 0 && Number.isFinite(item.elbow) && Number.isFinite(item.armElevation));
}

export function assessShoulderPressFrame(frame) {
    const samples = samplesFor(frame);
    if (!samples.length) return { valid: false, phase: "tracking-lost", angle: null, feedback: "Keep at least one shoulder, elbow, wrist and hip visible." };
    const primary = [...samples].sort((a, b) => b.quality - a.quality)[0];
    const asymmetry = samples.length === 2 ? Math.abs(samples[0].elbow - samples[1].elbow) : null;
    const phase = primary.overhead ? "overhead"
        : primary.elbow <= SHOULDER_PRESS_THRESHOLDS.bottomElbow ? "bottom" : "pressing";
    return {
        valid: true,
        phase,
        side: primary.side,
        angle: primary.elbow,
        shoulderAngle: primary.shoulderAngle,
        armElevation: primary.armElevation,
        asymmetryDegrees: asymmetry,
        trackingConfidence: primary.quality,
        feedback: asymmetry !== null && asymmetry > SHOULDER_PRESS_THRESHOLDS.asymmetryDegrees
            ? `Current left/right elbow-angle difference is ${asymmetry.toFixed(0)}°. Press both arms through a controlled range.`
            : primary.overhead
                ? `Overhead reach detected; elbow angle ${primary.elbow.toFixed(0)}°. Lower under control to complete the cycle.`
                : `Overhead reach is not detected yet. Press until the wrist is above the shoulder; current elbow angle ${primary.elbow.toFixed(0)}°.`
    };
}

export function detectShoulderPressReps(frames = []) {
    const reps = [];
    let phase = "waiting-bottom";
    let activeSide = null;
    let startTime = null;
    let topTime = null;
    let bottomAngle = null;
    let bottomShoulderAngle = null;
    let bottomAngles = {};
    let topAngles = {};
    let topShoulderAngles = {};
    let maxElevations = { left: null, right: null };
    let topConfirmations = 0;
    let confidenceValues = [];
    let elbowWindow = [];
    let lastTime = null;

    const reset = () => {
        phase = "waiting-bottom";
        activeSide = null;
        startTime = null;
        topTime = null;
        bottomAngle = null;
        bottomShoulderAngle = null;
        bottomAngles = {};
        topAngles = {};
        topShoulderAngles = {};
        maxElevations = { left: null, right: null };
        topConfirmations = 0;
        confidenceValues = [];
        elbowWindow = [];
    };

    for (const frame of frames) {
        const samples = samplesFor(frame);
        const t = timeOf(frame);
        if (!samples.length) {
            if (phase !== "waiting-bottom") reset();
            lastTime = t;
            continue;
        }
        if (hasTrackingGap(lastTime, t, SHOULDER_PRESS_THRESHOLDS.maxFrameGap)) reset();
        lastTime = t;

        if (phase === "waiting-bottom") {
            const bottomCandidates = samples.filter((item) => item.elbow <= SHOULDER_PRESS_THRESHOLDS.bottomElbow)
                .sort((a, b) => b.quality - a.quality);
            const primary = bottomCandidates[0];
            if (primary) {
                phase = "bottom";
                activeSide = primary.side;
                startTime = t;
                bottomAngle = primary.elbow;
                bottomShoulderAngle = primary.shoulderAngle;
                bottomAngles = Object.fromEntries(samples.map((item) => [item.side, item.elbow]));
                maxElevations = Object.fromEntries(samples.map((item) => [item.side, item.armElevation]));
                confidenceValues = samples.map((item) => item.quality);
                elbowWindow = [primary.elbow];
            }
            continue;
        }

        for (const item of samples) {
            maxElevations[item.side] = Number.isFinite(maxElevations[item.side])
                ? Math.max(maxElevations[item.side], item.armElevation) : item.armElevation;
        }
        const active = samples.find((item) => item.side === activeSide);
        if (!active) { reset(); continue; }
        const elbow = pushSmoothed(elbowWindow, active.elbow, 3);
        confidenceValues.push(...samples.map((item) => item.quality));

        if (phase === "bottom" && elbow >= SHOULDER_PRESS_THRESHOLDS.pressStart) {
            phase = "pressing";
        } else if (phase === "pressing") {
            if (elbow >= SHOULDER_PRESS_THRESHOLDS.topElbow && active.overhead) {
                topConfirmations += 1;
                if (topConfirmations >= SHOULDER_PRESS_THRESHOLDS.topConfirmFrames) {
                    phase = "top";
                    topTime = t;
                    topAngles = Object.fromEntries(samples.map((item) => [item.side, item.elbow]));
                    topShoulderAngles = Object.fromEntries(samples.map((item) => [item.side, item.shoulderAngle]));
                    for (const item of samples) {
                        maxElevations[item.side] = Math.max(maxElevations[item.side] ?? item.armElevation, item.armElevation);
                    }
                }
            } else {
                topConfirmations = 0;
            }
        } else if (phase === "top" && (elbow <= SHOULDER_PRESS_THRESHOLDS.topElbow - 5 || !active.overhead)) {
            phase = "lowering";
        } else if (phase === "lowering" && elbow > SHOULDER_PRESS_THRESHOLDS.bottomReturn + 8 && !active.overhead) {
            phase = "bottom-returning";
        } else if ((phase === "lowering" || phase === "bottom-returning") && elbow <= SHOULDER_PRESS_THRESHOLDS.bottomReturn) {
            const duration = t - startTime;
            const pressingDuration = topTime - startTime;
            const loweringDuration = t - topTime;
            if (duration >= SHOULDER_PRESS_THRESHOLDS.minDuration && duration <= SHOULDER_PRESS_THRESHOLDS.maxDuration &&
                pressingDuration > 0 && loweringDuration > 0) {
                const trackingConfidence = mean(confidenceValues) * 100;
                const leftTop = topAngles.left;
                const rightTop = topAngles.right;
                const elbowDifference = Number.isFinite(leftTop) && Number.isFinite(rightTop)
                    ? Math.abs(leftTop - rightTop) : null;
                const elevationDifference = Number.isFinite(maxElevations.left) && Number.isFinite(maxElevations.right)
                    ? Math.abs(maxElevations.left - maxElevations.right) : null;
                const feedback = [];
                if (elbowDifference !== null && elbowDifference > SHOULDER_PRESS_THRESHOLDS.asymmetryDegrees) {
                    feedback.push(`At the tracked top, left/right elbow angles differed by ${elbowDifference.toFixed(0)}°.`);
                } else if (elevationDifference !== null && elevationDifference > SHOULDER_PRESS_THRESHOLDS.asymmetryDegrees) {
                    feedback.push(`Maximum left/right arm elevation differed by ${elevationDifference.toFixed(0)}°.`);
                } else if (elbowDifference !== null) {
                    feedback.push(`At the tracked top, left/right elbow angles differed by ${elbowDifference.toFixed(0)}°.`);
                } else {
                    feedback.push(`Only the ${activeSide} arm was reliably visible; bilateral consistency was not measured.`);
                }
                feedback.push(`Pressing ${pressingDuration.toFixed(2)}s; lowering ${loweringDuration.toFixed(2)}s.`);
                feedback.push(`Landmark visibility confidence averaged ${trackingConfidence.toFixed(0)}%.`);
                feedback.push("Overhead press and return cycle detected; dumbbell weight is not measured.");
                reps.push(makeRep({
                    repNumber: reps.length + 1,
                    side: activeSide,
                    startTime,
                    topTime,
                    endTime: t,
                    topAngle: topAngles[activeSide],
                    bottomAngle,
                    elbowAngle: topAngles[activeSide],
                    shoulderAngle: topShoulderAngles[activeSide] ?? bottomShoulderAngle,
                    confidence: trackingConfidence,
                    feedback,
                    metrics: {
                        leftBottomElbowAngle: bottomAngles.left ?? null,
                        rightBottomElbowAngle: bottomAngles.right ?? null,
                        leftTopElbowAngle: topAngles.left ?? null,
                        rightTopElbowAngle: topAngles.right ?? null,
                        leftShoulderAngleAtTop: topShoulderAngles.left ?? null,
                        rightShoulderAngleAtTop: topShoulderAngles.right ?? null,
                        leftArmElevationMax: maxElevations.left,
                        rightArmElevationMax: maxElevations.right,
                        topElbowAngleDifference: elbowDifference,
                        armElevationDifference: elevationDifference,
                        pressingDurationSeconds: pressingDuration,
                        loweringDurationSeconds: loweringDuration,
                        trackingConfidence
                    }
                }));
            }
            reset();
        }
    }
    return reps;
}
