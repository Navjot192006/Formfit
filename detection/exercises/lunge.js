import { angle, confidence, makeRep, SIDES, torsoInclination, timeOf, hasTrackingGap, mean, pushSmoothed } from "./shared.js";

// Camera-relative cycle limits for this prototype; they require validation with labelled clips.
export const LUNGE_THRESHOLDS = Object.freeze({
    minVisibility: 0.6,
    standing: 150,
    descend: 132,
    bottom: 118,
    rise: 138,
    returnToStand: 150,
    sideSeparation: 14,
    minDuration: 0.5,
    maxDuration: 20,
    maxFrameGap: 0.75,
    confirmFrames: 2
});

function samplesFor(frame) {
    return SIDES.map((def) => ({
        side: def.side,
        knee: angle(frame, def.side, "knee"),
        hip: angle(frame, def.side, "hip"),
        torsoInclination: torsoInclination(frame, def.side),
        quality: confidence(frame, [def.shoulder, def.hip, def.knee, def.ankle], LUNGE_THRESHOLDS.minVisibility)
    })).filter((item) => item.quality > 0 && Number.isFinite(item.knee) && Number.isFinite(item.hip));
}

function identifyFrontLeg(samples) {
    if (samples.length !== 2) return null;
    const [left, right] = samples;
    const difference = Math.abs(left.knee - right.knee);
    if (difference < LUNGE_THRESHOLDS.sideSeparation) return null;
    const front = left.knee < right.knee ? left : right;
    const rear = front === left ? right : left;
    if (front.knee > LUNGE_THRESHOLDS.descend || rear.knee < LUNGE_THRESHOLDS.returnToStand - 25) return null;
    return { front, rear, difference };
}

export function assessLungeFrame(frame) {
    const samples = samplesFor(frame);
    if (samples.length !== 2) {
        return { valid: false, phase: "tracking-lost", angle: null, feedback: "Keep both shoulders, hips, knees and ankles visible; use a front or three-quarter view." };
    }
    const identified = identifyFrontLeg(samples);
    if (!identified) {
        const standing = samples.every((item) => item.knee >= LUNGE_THRESHOLDS.standing);
        return {
            valid: true,
            phase: standing ? "standing" : "side-unclear",
            angle: Math.min(...samples.map((item) => item.knee)),
            feedback: standing
                ? "Both knees are visible; begin one lunge at a time."
                : "Side is unclear because both knees are similarly bent. Turn slightly and keep both legs visible."
        };
    }
    return {
        valid: true,
        phase: identified.front.knee <= LUNGE_THRESHOLDS.bottom ? "bottom" : "descending-or-rising",
        side: identified.front.side,
        angle: identified.front.knee,
        rearKneeAngle: identified.rear.knee,
        trackingConfidence: Math.min(identified.front.quality, identified.rear.quality),
        feedback: `${identified.front.side[0].toUpperCase()}${identified.front.side.slice(1)} leg is the more flexed side in this view.`
    };
}

export function detectLungeReps(frames = []) {
    const reps = [];
    let phase = "waiting-standing";
    let activeSide = null;
    let startTime = null;
    let bottomTime = null;
    let bottomConfirmations = 0;
    let bottomKnee = null;
    let topKnee = null;
    let standingAngles = { left: null, right: null };
    let standingTorso = { left: null, right: null };
    let minHip = null;
    let maxHip = null;
    let rearKneeAtBottom = null;
    let torsoAtStart = null;
    let torsoAtBottom = null;
    let confidences = [];
    let smoothed = { left: [], right: [] };
    let lastTime = null;

    const reset = () => {
        phase = "waiting-standing";
        activeSide = null;
        startTime = null;
        bottomTime = null;
        bottomConfirmations = 0;
        bottomKnee = null;
        topKnee = null;
        standingAngles = { left: null, right: null };
        standingTorso = { left: null, right: null };
        minHip = null;
        maxHip = null;
        rearKneeAtBottom = null;
        torsoAtStart = null;
        torsoAtBottom = null;
        confidences = [];
        smoothed = { left: [], right: [] };
    };

    for (const frame of frames) {
        const t = timeOf(frame);
        if (hasTrackingGap(lastTime, t, LUNGE_THRESHOLDS.maxFrameGap)) reset();
        lastTime = t;
        const rawSamples = samplesFor(frame);
        if (rawSamples.length !== 2) {
            if (phase !== "waiting-standing") reset();
            continue;
        }
        const samples = rawSamples.map((item) => ({
            ...item,
            knee: pushSmoothed(smoothed[item.side], item.knee, 3)
        }));
        const left = samples.find((item) => item.side === "left");
        const right = samples.find((item) => item.side === "right");

        if (phase === "waiting-standing") {
            if (left.knee >= LUNGE_THRESHOLDS.standing && right.knee >= LUNGE_THRESHOLDS.standing) {
                phase = "standing";
                standingAngles = { left: left.knee, right: right.knee };
                standingTorso = { left: left.torsoInclination, right: right.torsoInclination };
            }
            continue;
        }

        if (phase === "standing") {
            if (left.knee >= LUNGE_THRESHOLDS.standing && right.knee >= LUNGE_THRESHOLDS.standing) {
                standingAngles = { left: left.knee, right: right.knee };
                standingTorso = { left: left.torsoInclination, right: right.torsoInclination };
            }
            const candidate = identifyFrontLeg(samples);
            if (candidate && candidate.front.knee <= LUNGE_THRESHOLDS.descend) {
                activeSide = candidate.front.side;
                startTime = t;
                topKnee = standingAngles[activeSide] ?? candidate.front.knee;
                bottomKnee = candidate.front.knee;
                minHip = maxHip = candidate.front.hip;
                torsoAtStart = standingTorso[activeSide] ?? candidate.front.torsoInclination;
                confidences = [candidate.front.quality, candidate.rear.quality];
                phase = "descending";
            }
            continue;
        }

        const front = samples.find((item) => item.side === activeSide);
        const rear = samples.find((item) => item.side !== activeSide);
        if (!front || !rear) { reset(); continue; }
        bottomKnee = Math.min(bottomKnee, front.knee);
        minHip = Math.min(minHip, front.hip);
        maxHip = Math.max(maxHip, front.hip);
        confidences.push(front.quality, rear.quality);

        if (phase === "descending") {
            if (front.knee <= LUNGE_THRESHOLDS.bottom) {
                bottomConfirmations += 1;
                if (bottomConfirmations >= LUNGE_THRESHOLDS.confirmFrames) {
                    phase = "bottom";
                    bottomTime = t;
                    rearKneeAtBottom = rear.knee;
                    torsoAtBottom = front.torsoInclination;
                }
            } else {
                bottomConfirmations = 0;
                if (front.knee >= LUNGE_THRESHOLDS.returnToStand) reset();
            }
        } else if (phase === "bottom" && front.knee >= LUNGE_THRESHOLDS.rise) {
            phase = "ascending";
        } else if (phase === "ascending" && front.knee < LUNGE_THRESHOLDS.rise - 12) {
            phase = "bottom";
        } else if (phase === "ascending" && front.knee >= LUNGE_THRESHOLDS.returnToStand &&
            rear.knee >= LUNGE_THRESHOLDS.returnToStand) {
            const duration = t - startTime;
            const descentDuration = bottomTime - startTime;
            const ascentDuration = t - bottomTime;
            if (Number.isFinite(bottomTime) && duration >= LUNGE_THRESHOLDS.minDuration && duration <= LUNGE_THRESHOLDS.maxDuration) {
                const visibility = mean(confidences) * 100;
                const torsoChange = Number.isFinite(torsoAtStart) && Number.isFinite(torsoAtBottom)
                    ? Math.abs(torsoAtBottom - torsoAtStart) : null;
                reps.push(makeRep({
                    repNumber: reps.length + 1,
                    side: activeSide,
                    startTime,
                    bottomTime,
                    endTime: t,
                    topAngle: topKnee,
                    bottomAngle: bottomKnee,
                    kneeAngle: bottomKnee,
                    hipAngle: minHip,
                    confidence: visibility,
                    feedback: [
                        `${activeSide[0].toUpperCase()}${activeSide.slice(1)} front knee: ${bottomKnee.toFixed(0)}° at the lowest tracked point; the other knee was ${rearKneeAtBottom?.toFixed(0) ?? "not measured"}° there.`,
                        Number.isFinite(torsoChange) ? `Estimated torso inclination changed ${torsoChange.toFixed(0)}° between standing and the tracked low point.` : "Torso inclination was not measured reliably.",
                        "Complete lunge return to standing detected."
                    ],
                    metrics: {
                        frontKneeAngleAtStart: topKnee,
                        frontKneeAngleAtBottom: bottomKnee,
                        rearKneeAngleAtBottom: rearKneeAtBottom,
                        hipAngleMinimum: minHip,
                        hipAngleMaximum: maxHip,
                        torsoInclinationAtStart: torsoAtStart,
                        torsoInclinationAtBottom: torsoAtBottom,
                        torsoInclinationChange: torsoChange,
                        descentDurationSeconds: descentDuration,
                        ascentDurationSeconds: ascentDuration,
                        trackingConfidence: visibility
                    }
                }));
            }
            reset();
            if (left.knee >= LUNGE_THRESHOLDS.standing && right.knee >= LUNGE_THRESHOLDS.standing) phase = "standing";
        }
    }
    return reps;
}
