import { angle, confidence, makeRep, point, SIDES, torsoInclination, timeOf, hasTrackingGap, mean, pushSmoothed } from "./shared.js";

// Tunable prototype thresholds for a 2D hinge/lockout cycle; these are not
// universal technique rules and have not been calibrated on real videos.
export const DEADLIFT_THRESHOLDS = Object.freeze({
    minVisibility: 0.6,
    setupHipAngle: 175,
    setupMinTorsoInclination: 14,
    setupMinFrames: 3,
    setupMinDuration: 0.08,
    setupResetHipChange: 5,
    setupAbandonHipChange: 24,
    minHipExtension: 10,
    minTorsoExtension: 6,
    minHipVerticalRise: 0.015,
    lockoutHipAngle: 150,
    maxLockoutTorsoInclination: 55,
    minLockoutTorsoChange: 8,
    loweringStartAngle: 145,
    minLoweringHipChange: 7,
    minLoweringTorsoChange: 5,
    minHipVerticalLowering: 0.012,
    returnHipTolerance: 20,
    returnTorsoTolerance: 24,
    minHipRange: 22,
    minPhaseDuration: 0.12,
    minDuration: 0.6,
    maxDuration: 40,
    maxFrameGap: 0.9,
    topConfirmFrames: 2,
    loweringConfirmFrames: 2,
    returnConfirmFrames: 2,
    sideViewLikelyRatio: 0.45,
    frontOrDiagonalPossibleRatio: 0.9
});

function sample(frame, requiredSide = null) {
    const sides = requiredSide ? SIDES.filter((item) => item.side === requiredSide) : SIDES;
    return sides.map((def) => ({
        side: def.side,
        hip: angle(frame, def.side, "hip"),
        knee: angle(frame, def.side, "knee"),
        torsoInclination: torsoInclination(frame, def.side),
        hipY: point(frame, def.hip, DEADLIFT_THRESHOLDS.minVisibility)?.y ?? null,
        quality: confidence(frame, [def.shoulder, def.hip, def.knee, def.ankle], DEADLIFT_THRESHOLDS.minVisibility)
    })).filter((item) => item.quality > 0 && Number.isFinite(item.hip) && Number.isFinite(item.knee))
        .sort((a, b) => b.quality - a.quality)[0] || null;
}

function median(values) {
    const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!ordered.length) return null;
    const middle = Math.floor(ordered.length / 2);
    return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function medianObservation(observations, key) {
    return median(observations.map((item) => item[key]));
}

function observation(item, hip, knee, torso) {
    return {
        hip,
        knee,
        torso,
        hipY: item.hipY,
        quality: item.quality
    };
}

function selectAnalysisSide(frames) {
    if (!frames.length) return null;
    return SIDES.map(({ side }) => {
        let totalQuality = 0;
        let validFrames = 0;
        for (const frame of frames) {
            const item = sample(frame, side);
            if (!item) continue;
            totalQuality += item.quality;
            validFrames += 1;
        }
        return { side, score: totalQuality / frames.length, validFrames };
    }).sort((a, b) => b.score - a.score || b.validFrames - a.validFrames)[0]?.side || null;
}

/**
 * Rough 2D camera-view advisory based on projected shoulder/hip width relative
 * to torso length. It does not reject a clip and is not a calibrated view model.
 */
export function assessDeadliftView(frames = []) {
    const ratios = [];
    for (const frame of frames) {
        const leftShoulder = point(frame, 11, 0.45);
        const rightShoulder = point(frame, 12, 0.45);
        const leftHip = point(frame, 23, 0.45);
        const rightHip = point(frame, 24, 0.45);
        if (!leftShoulder || !rightShoulder || !leftHip || !rightHip) continue;

        const leftTorso = Math.hypot(leftShoulder.x - leftHip.x, leftShoulder.y - leftHip.y);
        const rightTorso = Math.hypot(rightShoulder.x - rightHip.x, rightShoulder.y - rightHip.y);
        const torsoLength = (leftTorso + rightTorso) / 2;
        if (!Number.isFinite(torsoLength) || torsoLength < 1e-4) continue;
        const shoulderWidth = Math.hypot(leftShoulder.x - rightShoulder.x, leftShoulder.y - rightShoulder.y);
        const hipWidth = Math.hypot(leftHip.x - rightHip.x, leftHip.y - rightHip.y);
        const ratio = ((shoulderWidth + hipWidth) / 2) / torsoLength;
        if (Number.isFinite(ratio)) ratios.push(ratio);
    }

    const projectionRatio = median(ratios);
    let status = "view-unavailable";
    if (ratios.length >= 6) {
        status = projectionRatio <= DEADLIFT_THRESHOLDS.sideViewLikelyRatio
            ? "side-profile-likely"
            : projectionRatio >= DEADLIFT_THRESHOLDS.frontOrDiagonalPossibleRatio
                ? "front-or-diagonal-possible"
                : "view-unclear";
    }
    return { status, projectionRatio, measuredFrames: ratios.length };
}

export function assessDeadliftFrame(frame) {
    const item = sample(frame);
    if (!item) return { valid: false, phase: "tracking-lost", angle: null, feedback: "Use a steady side view and keep shoulder, hip, knee and ankle visible." };
    const torso = Number.isFinite(item.torsoInclination) ? `${item.torsoInclination.toFixed(0)}°` : "not measured";
    return {
        valid: true,
        phase: item.hip <= DEADLIFT_THRESHOLDS.setupHipAngle ? "setup / hinge" : "standing / lockout",
        side: item.side,
        angle: item.hip,
        hipAngle: item.hip,
        kneeAngle: item.knee,
        torsoInclination: item.torsoInclination,
        trackingConfidence: item.quality,
        feedback: `Estimated 2D hip angle ${item.hip.toFixed(0)}°; torso inclination ${torso}. This does not measure spinal curvature, bar path, or load.`
    };
}

export function detectDeadliftReps(frames = []) {
    const reps = [];
    const side = selectAnalysisSide(frames);
    if (!side) return reps;

    let phase = "waiting-start";
    let setupStartedAt = null;
    let setupObservations = [];
    let liftStartTime = null;
    let lockoutTime = null;
    let lockoutCandidateTime = null;
    let loweringStartTime = null;
    let loweringCandidateTime = null;
    let returnCandidateTime = null;
    let startHip = null;
    let startKnee = null;
    let startTorso = null;
    let startHipY = null;
    let lockoutHip = null;
    let lockoutKnee = null;
    let lockoutTorso = null;
    let lockoutHipY = null;
    let minHip = null;
    let maxHip = null;
    let minKnee = null;
    let maxKnee = null;
    let topConfirmations = 0;
    let loweringConfirmations = 0;
    let returnConfirmations = 0;
    let topObservations = [];
    let returnObservations = [];
    let confidenceValues = [];
    let hipWindow = [];
    let kneeWindow = [];
    let torsoWindow = [];
    let lastValidTime = null;

    const resetCycle = ({ clearSmoothing = false } = {}) => {
        phase = "waiting-start";
        setupStartedAt = null;
        setupObservations = [];
        liftStartTime = null;
        lockoutTime = null;
        lockoutCandidateTime = null;
        loweringStartTime = null;
        loweringCandidateTime = null;
        returnCandidateTime = null;
        startHip = startKnee = startTorso = startHipY = null;
        lockoutHip = lockoutKnee = lockoutTorso = lockoutHipY = null;
        minHip = maxHip = minKnee = maxKnee = null;
        topConfirmations = loweringConfirmations = returnConfirmations = 0;
        topObservations = [];
        returnObservations = [];
        confidenceValues = [];
        if (clearSmoothing) {
            hipWindow = [];
            kneeWindow = [];
            torsoWindow = [];
        }
    };

    const startSetup = (items, time) => {
        phase = "setup";
        setupStartedAt = time;
        setupObservations = items.slice(-60);
    };

    const updateExtremes = (item) => {
        minHip = minHip === null ? item.hip : Math.min(minHip, item.hip);
        maxHip = maxHip === null ? item.hip : Math.max(maxHip, item.hip);
        minKnee = minKnee === null ? item.knee : Math.min(minKnee, item.knee);
        maxKnee = maxKnee === null ? item.knee : Math.max(maxKnee, item.knee);
    };

    for (const frame of frames) {
        const t = timeOf(frame);
        const raw = sample(frame, side);
        if (!raw) {
            if (phase !== "waiting-start" && Number.isFinite(lastValidTime) &&
                t - lastValidTime > DEADLIFT_THRESHOLDS.maxFrameGap) {
                resetCycle({ clearSmoothing: true });
            }
            continue;
        }
        if (hasTrackingGap(lastValidTime, t, DEADLIFT_THRESHOLDS.maxFrameGap)) {
            resetCycle({ clearSmoothing: true });
        }
        lastValidTime = t;

        const hip = pushSmoothed(hipWindow, raw.hip, 3);
        const knee = pushSmoothed(kneeWindow, raw.knee, 3);
        const torso = Number.isFinite(raw.torsoInclination)
            ? pushSmoothed(torsoWindow, raw.torsoInclination, 3) : null;
        const current = observation(raw, hip, knee, torso);

        if (phase === "waiting-start") {
            if (hip <= DEADLIFT_THRESHOLDS.setupHipAngle && Number.isFinite(torso) &&
                torso >= DEADLIFT_THRESHOLDS.setupMinTorsoInclination) {
                startSetup([current], t);
            }
            continue;
        }

        if (phase === "setup") {
            const baselineHip = medianObservation(setupObservations, "hip");
            const baselineTorso = medianObservation(setupObservations, "torso");
            const baselineHipY = medianObservation(setupObservations, "hipY");

            // Keep moving setup baselines with the lifter during the approach;
            // this prevents the initial bend from becoming a counted rep.
            if (hip <= baselineHip - DEADLIFT_THRESHOLDS.setupResetHipChange) {
                startSetup([current], t);
                continue;
            }

            const torsoExtension = Number.isFinite(baselineTorso) && Number.isFinite(torso)
                ? baselineTorso - torso : 0;
            const verticalRise = Number.isFinite(baselineHipY) && Number.isFinite(current.hipY)
                ? baselineHipY - current.hipY : 0;
            const beganLift = hip >= baselineHip + DEADLIFT_THRESHOLDS.minHipExtension &&
                (torsoExtension >= DEADLIFT_THRESHOLDS.minTorsoExtension || verticalRise >= DEADLIFT_THRESHOLDS.minHipVerticalRise);

            if (beganLift && setupObservations.length >= DEADLIFT_THRESHOLDS.setupMinFrames &&
                t - setupStartedAt >= DEADLIFT_THRESHOLDS.setupMinDuration) {
                startHip = baselineHip;
                startKnee = medianObservation(setupObservations, "knee");
                startTorso = baselineTorso;
                startHipY = baselineHipY;
                liftStartTime = t;
                phase = "lifting";
                confidenceValues = setupObservations.map((item) => item.quality);
                updateExtremes(current);
            } else {
                setupObservations.push(current);
                if (setupObservations.length > 60) setupObservations.shift();
                if (hip >= DEADLIFT_THRESHOLDS.setupHipAngle + DEADLIFT_THRESHOLDS.setupAbandonHipChange) {
                    resetCycle();
                }
                continue;
            }
        }

        updateExtremes(current);
        confidenceValues.push(current.quality);

        if (phase === "lifting") {
            const torsoProgress = Number.isFinite(startTorso) && Number.isFinite(torso)
                ? startTorso - torso : 0;
            const verticalRise = Number.isFinite(startHipY) && Number.isFinite(current.hipY)
                ? startHipY - current.hipY : 0;
            const reachedLockout = hip >= DEADLIFT_THRESHOLDS.lockoutHipAngle &&
                Number.isFinite(torso) && torso <= DEADLIFT_THRESHOLDS.maxLockoutTorsoInclination &&
                (torsoProgress >= DEADLIFT_THRESHOLDS.minLockoutTorsoChange || verticalRise >= DEADLIFT_THRESHOLDS.minHipVerticalRise);
            if (reachedLockout) {
                if (topConfirmations === 0) lockoutCandidateTime = t;
                topConfirmations += 1;
                topObservations.push(current);
                if (topConfirmations >= DEADLIFT_THRESHOLDS.topConfirmFrames) {
                    phase = "lockout";
                    lockoutTime = lockoutCandidateTime;
                    lockoutHip = medianObservation(topObservations, "hip");
                    lockoutKnee = medianObservation(topObservations, "knee");
                    lockoutTorso = medianObservation(topObservations, "torso");
                    lockoutHipY = medianObservation(topObservations, "hipY");
                }
            } else {
                topConfirmations = 0;
                lockoutCandidateTime = null;
                topObservations = [];
            }
        } else if (phase === "lockout") {
            const torsoLowering = Number.isFinite(lockoutTorso) && Number.isFinite(torso)
                ? torso - lockoutTorso : 0;
            const hipMovingDown = Number.isFinite(lockoutHipY) && Number.isFinite(current.hipY)
                ? current.hipY - lockoutHipY : 0;
            if (hip <= lockoutHip - DEADLIFT_THRESHOLDS.minLoweringHipChange &&
                (torsoLowering >= DEADLIFT_THRESHOLDS.minLoweringTorsoChange ||
                    hipMovingDown >= DEADLIFT_THRESHOLDS.minHipVerticalLowering)) {
                if (loweringConfirmations === 0) loweringCandidateTime = t;
                loweringConfirmations += 1;
                if (loweringConfirmations >= DEADLIFT_THRESHOLDS.loweringConfirmFrames) {
                    phase = "lowering";
                    loweringStartTime = loweringCandidateTime;
                }
            } else {
                loweringConfirmations = 0;
                loweringCandidateTime = null;
            }
        } else if (phase === "lowering") {
            const nearSetupAngle = hip <= startHip + DEADLIFT_THRESHOLDS.returnHipTolerance;
            const nearSetupTorso = Number.isFinite(startTorso) && Number.isFinite(torso)
                ? torso >= startTorso - DEADLIFT_THRESHOLDS.returnTorsoTolerance : false;
            const nearSetupHeight = Number.isFinite(startHipY) && Number.isFinite(current.hipY)
                ? current.hipY >= startHipY - DEADLIFT_THRESHOLDS.minHipVerticalRise : false;
            if (nearSetupAngle && (nearSetupTorso || nearSetupHeight)) {
                if (returnConfirmations === 0) returnCandidateTime = t;
                returnConfirmations += 1;
                returnObservations.push(current);

                if (returnConfirmations >= DEADLIFT_THRESHOLDS.returnConfirmFrames) {
                    const endTime = returnCandidateTime;
                    const duration = endTime - liftStartTime;
                    const liftingDuration = lockoutTime - liftStartTime;
                    const loweringDuration = endTime - loweringStartTime;
                    const pauseDuration = Math.max(0, duration - liftingDuration - loweringDuration);
                    const torsoChange = Number.isFinite(startTorso) && Number.isFinite(lockoutTorso)
                        ? Math.abs(startTorso - lockoutTorso) : null;
                    const hipRange = maxHip - minHip;
                    const visibilityScore = mean(confidenceValues) * 100;

                    if (duration >= DEADLIFT_THRESHOLDS.minDuration && duration <= DEADLIFT_THRESHOLDS.maxDuration &&
                        liftingDuration >= DEADLIFT_THRESHOLDS.minPhaseDuration &&
                        loweringDuration >= DEADLIFT_THRESHOLDS.minPhaseDuration &&
                        hipRange >= DEADLIFT_THRESHOLDS.minHipRange) {
                        const feedback = [];
                        feedback.push(Number.isFinite(torsoChange)
                            ? `Estimated image-plane torso inclination changed ${torsoChange.toFixed(0)}° from setup to lockout; this does not measure spinal curvature.`
                            : "Torso inclination could not be measured reliably in this clip.");
                        feedback.push(`The measured lifting phase was ${liftingDuration.toFixed(2)}s and lowering phase ${loweringDuration.toFixed(2)}s.`);
                        if (pauseDuration >= 0.1) feedback.push(`${pauseDuration.toFixed(2)}s was measured at lockout before lowering began.`);
                        feedback.push(`Mean MediaPipe visibility score for the required landmarks was ${visibilityScore.toFixed(0)}%; this is not form accuracy or exercise-recognition confidence.`);
                        feedback.push("A hinge, lockout and confirmed return were observed. Bar path and load are not measured.");

                        reps.push(makeRep({
                            repNumber: reps.length + 1,
                            side,
                            startTime: liftStartTime,
                            lockoutTime,
                            endTime,
                            topAngle: lockoutHip,
                            bottomAngle: startHip,
                            hipAngle: minHip,
                            kneeAngle: minKnee,
                            torsoAngle: startTorso,
                            confidence: visibilityScore,
                            feedback,
                            metrics: {
                                startHipAngle: startHip,
                                lockoutHipAngle: lockoutHip,
                                minimumHipAngle: minHip,
                                maximumHipAngle: maxHip,
                                startKneeAngle: startKnee,
                                minimumKneeAngle: minKnee,
                                maximumKneeAngle: maxKnee,
                                torsoInclinationAtStart: startTorso,
                                torsoInclinationAtLockout: lockoutTorso,
                                torsoInclinationChange: torsoChange,
                                liftingDurationSeconds: liftingDuration,
                                loweringDurationSeconds: loweringDuration,
                                pauseDurationSeconds: pauseDuration,
                                trackingConfidence: visibilityScore
                            }
                        }));
                    }

                    // The stable return frames also establish the next setup,
                    // allowing consecutive reps without losing their boundary.
                    startSetup(returnObservations, returnCandidateTime);
                    returnObservations = [];
                    returnConfirmations = 0;
                    liftStartTime = lockoutTime = lockoutCandidateTime = loweringStartTime = loweringCandidateTime = null;
                    startHip = startKnee = startTorso = startHipY = null;
                    lockoutHip = lockoutKnee = lockoutTorso = lockoutHipY = null;
                    minHip = maxHip = minKnee = maxKnee = null;
                    topConfirmations = loweringConfirmations = 0;
                    topObservations = [];
                    confidenceValues = [];
                    continue;
                }
            } else {
                returnConfirmations = 0;
                returnCandidateTime = null;
                returnObservations = [];
            }

        }

        if (["lifting", "lockout", "lowering"].includes(phase) && Number.isFinite(liftStartTime) &&
            t - liftStartTime > DEADLIFT_THRESHOLDS.maxDuration) {
            resetCycle();
        }
    }
    return reps;
}
