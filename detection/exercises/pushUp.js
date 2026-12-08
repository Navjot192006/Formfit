import { angle, bodyAlignment, confidence, makeRep, SIDES, timeOf, hasTrackingGap, mean, pushSmoothed } from "./shared.js";

// These are movement-cycle thresholds for this 2D prototype, not universal form standards.
export const PUSH_UP_THRESHOLDS = Object.freeze({
    minVisibility: 0.55,
    topEnter: 155,
    lowerEnter: 128,
    bottomEnter: 102,
    bottomExit: 130,
    riseEnter: 134,
    topReturn: 155,
    minDuration: 0.45,
    minPhaseDuration: 0.12,
    maxDuration: 30,
    maxFrameGap: 0.75,
    bottomFrames: 2
});

function sideSample(frame) {
    return SIDES.map((def) => {
        const indices = [def.shoulder, def.elbow, def.wrist, def.hip, def.ankle];
        const quality = confidence(frame, indices, PUSH_UP_THRESHOLDS.minVisibility);
        return {
            side: def.side,
            elbow: angle(frame, def.side, "elbow"),
            shoulder: angle(frame, def.side, "shoulder"),
            quality,
            alignment: bodyAlignment(frame, def.side)
        };
    }).filter((item) => item.quality > 0 && Number.isFinite(item.elbow) && item.alignment)
        .sort((a, b) => b.quality - a.quality)[0] || null;
}

export function assessPushUpFrame(frame) {
    const sample = sideSample(frame);
    if (!sample) return { valid: false, phase: "tracking-lost", angle: null, feedback: "Keep one shoulder, elbow, wrist, hip and ankle visible from the side." };
    const phase = sample.elbow >= PUSH_UP_THRESHOLDS.topReturn ? "top"
        : sample.elbow <= PUSH_UP_THRESHOLDS.bottomExit ? "bottom" : "moving";
    const deviation = sample.alignment.deviation;
    return {
        valid: true,
        phase,
        side: sample.side,
        angle: sample.elbow,
        shoulderAngle: sample.shoulder,
        bodyAlignmentDeviation: deviation,
        trackingConfidence: sample.quality,
        feedback: deviation > 0.2
            ? `Elbow angle ${sample.elbow.toFixed(0)}°; estimated body-line deviation is ${deviation.toFixed(2)} of shoulder-to-ankle length. Keep your hips closer to that line.`
            : `Elbow angle ${sample.elbow.toFixed(0)}°; estimated body-line deviation is ${deviation.toFixed(2)}. Lower under control, then return to the top.`
    };
}

export function detectPushUpReps(frames = []) {
    const reps = [];
    let phase = "waiting-top";
    let activeSide = null;
    let startTime = null;
    let descentStart = null;
    let bottomTime = null;
    let topAngle = null;
    let bottomAngle = null;
    let bottomShoulderAngle = null;
    let bottomCount = 0;
    let lastTime = null;
    let smoothedAngles = [];
    let alignments = [];
    let confidences = [];

    const reset = () => {
        phase = "waiting-top";
        activeSide = null;
        startTime = null;
        descentStart = null;
        bottomTime = null;
        topAngle = null;
        bottomAngle = null;
        bottomShoulderAngle = null;
        bottomCount = 0;
        smoothedAngles = [];
        alignments = [];
        confidences = [];
    };

    for (const frame of frames) {
        const sample = sideSample(frame);
        const t = timeOf(frame);
        if (!sample) {
            if (phase !== "waiting-top") reset();
            lastTime = t;
            continue;
        }
        if (hasTrackingGap(lastTime, t, PUSH_UP_THRESHOLDS.maxFrameGap) ||
            (activeSide && sample.side !== activeSide)) reset();
        lastTime = t;

        const elbow = pushSmoothed(smoothedAngles, sample.elbow, 3);
        const alignment = sample.alignment.deviation;
        if (phase !== "waiting-top") {
            alignments.push(alignment);
            confidences.push(sample.quality);
        }

        if (phase === "waiting-top") {
            if (elbow >= PUSH_UP_THRESHOLDS.topEnter) {
                phase = "top";
                activeSide = sample.side;
                startTime = t;
                topAngle = elbow;
                alignments = [alignment];
                confidences = [sample.quality];
            }
            continue;
        }

        if (phase === "top" && elbow <= PUSH_UP_THRESHOLDS.lowerEnter) {
            phase = "lowering";
            descentStart = t;
        } else if (phase === "lowering") {
            if (elbow <= PUSH_UP_THRESHOLDS.bottomEnter && t - startTime >= PUSH_UP_THRESHOLDS.minPhaseDuration) {
                bottomCount += 1;
                if (bottomCount >= PUSH_UP_THRESHOLDS.bottomFrames) {
                    phase = "bottom";
                    bottomTime = t;
                    bottomAngle = elbow;
                    bottomShoulderAngle = sample.shoulder;
                }
            } else {
                bottomCount = 0;
                if (elbow >= PUSH_UP_THRESHOLDS.topEnter) reset();
            }
        } else if (phase === "bottom" && elbow >= PUSH_UP_THRESHOLDS.riseEnter) {
            phase = "rising";
        } else if (phase === "rising" && elbow <= PUSH_UP_THRESHOLDS.bottomExit) {
            // A reversal before lockout is still the same incomplete repetition.
            phase = "bottom";
        } else if (phase === "rising" && elbow >= PUSH_UP_THRESHOLDS.topReturn) {
            const duration = t - startTime;
            const descentDuration = bottomTime - descentStart;
            const ascentDuration = t - bottomTime;
            if (duration >= PUSH_UP_THRESHOLDS.minDuration && duration <= PUSH_UP_THRESHOLDS.maxDuration &&
                descentDuration >= PUSH_UP_THRESHOLDS.minPhaseDuration && ascentDuration >= PUSH_UP_THRESHOLDS.minPhaseDuration) {
                const meanDeviation = mean(alignments);
                const maxDeviation = Math.max(...alignments);
                const trackingConfidence = mean(confidences) * 100;
                const feedback = [];
                feedback.push(maxDeviation > 0.2
                    ? `Body-line deviation reached ${maxDeviation.toFixed(2)} of shoulder-to-ankle length.`
                    : "Shoulder, hip and ankle stayed close to one estimated body line.");
                feedback.push(`Lowering ${descentDuration.toFixed(2)}s; rising ${ascentDuration.toFixed(2)}s.`);
                feedback.push(`Landmark visibility confidence averaged ${trackingConfidence.toFixed(0)}%.`);
                feedback.push("Complete push-up cycle detected.");
                reps.push(makeRep({
                    repNumber: reps.length + 1,
                    side: activeSide,
                    startTime,
                    bottomTime,
                    endTime: t,
                    topAngle,
                    bottomAngle,
                    kneeAngle: null,
                    elbowAngle: bottomAngle,
                    shoulderAngle: bottomShoulderAngle,
                    confidence: trackingConfidence,
                    feedback,
                    metrics: {
                        topElbowAngle: topAngle,
                        bottomElbowAngle: bottomAngle,
                        bottomShoulderAngle,
                        elbowAngleRange: topAngle - bottomAngle,
                        meanBodyLineDeviation: meanDeviation,
                        maxBodyLineDeviation: maxDeviation,
                        descentDurationSeconds: descentDuration,
                        ascentDurationSeconds: ascentDuration,
                        trackingConfidence
                    }
                }));
            }
            reset();
            // Reuse a visible top frame to arm the next cycle without counting a held position.
            phase = "top";
            activeSide = sample.side;
            startTime = t;
            topAngle = elbow;
            alignments = [alignment];
            confidences = [sample.quality];
        }
    }
    return reps;
}
