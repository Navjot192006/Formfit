import { bodyAlignment, confidence, mean, SIDES, timeOf } from "./shared.js";

// Short pose gaps break the displayed hold; duration is never added across the gap.
export const PLANK_THRESHOLDS = Object.freeze({
    minVisibility: 0.6,
    maxBodyLineDeviation: 0.18,
    maxVerticalSlope: 0.5,
    graceSeconds: 0.75
});

export function assessPlankFrame(frame) {
    const sample = SIDES.map((def) => ({
        side: def.side,
        quality: confidence(frame, [def.shoulder, def.hip, def.ankle], PLANK_THRESHOLDS.minVisibility),
        alignment: bodyAlignment(frame, def.side)
    })).filter((item) => item.quality > 0 && item.alignment)
        .sort((a, b) => b.quality - a.quality)[0] || null;
    if (!sample) return { valid: false, observed: false, aligned: false, phase: "tracking-lost", feedback: "Tracking lost. Keep one shoulder, hip and ankle visible from the side." };
    const aligned = sample.alignment.deviation <= PLANK_THRESHOLDS.maxBodyLineDeviation &&
        sample.alignment.verticalSlope <= PLANK_THRESHOLDS.maxVerticalSlope;
    return {
        valid: aligned,
        observed: true,
        aligned,
        phase: aligned ? "valid-hold" : "position-adjustment",
        side: sample.side,
        deviation: sample.alignment.deviation,
        verticalSlope: sample.alignment.verticalSlope,
        trackingConfidence: sample.quality,
        feedback: aligned
            ? `Body-line observation recorded; normalized deviation ${sample.alignment.deviation.toFixed(2)}.`
            : `Position adjustment: normalized body-line deviation ${sample.alignment.deviation.toFixed(2)}, slope ${sample.alignment.verticalSlope.toFixed(2)}.`
    };
}

export function analyzePlankHold(frames = [], { sessionDuration = null, finalized = false } = {}) {
    let validSeconds = 0;
    let currentSeconds = 0;
    let bestSeconds = 0;
    let previousFrameValid = false;
    let lastValidTime = null;
    let interruptionCounted = false;
    let alignmentObservations = 0;
    let alignedObservations = 0;
    let trackingInterruptions = 0;
    let deviations = [];
    let confidenceValues = [];
    let lastAssessment = null;
    let lastObservedTime = null;

    for (const frame of frames) {
        const time = Number(frame?.time);
        if (!Number.isFinite(time)) continue;
        const assessment = assessPlankFrame(frame);
        lastAssessment = assessment;
        if (assessment.observed) {
            alignmentObservations += 1;
            deviations.push(assessment.deviation);
            confidenceValues.push(assessment.trackingConfidence);
            if (assessment.valid) alignedObservations += 1;
        }

        if (assessment.valid) {
            if (lastValidTime !== null) {
                const delta = time - lastValidTime;
                if (delta > 0 && delta <= PLANK_THRESHOLDS.graceSeconds) {
                    if (previousFrameValid) {
                        validSeconds += delta;
                        currentSeconds += delta;
                    }
                } else {
                    if (!interruptionCounted) trackingInterruptions += 1;
                    currentSeconds = 0;
                    interruptionCounted = false;
                }
            } else {
                currentSeconds = 0;
            }
            lastValidTime = time;
            interruptionCounted = false;
            previousFrameValid = true;
            bestSeconds = Math.max(bestSeconds, currentSeconds);
        } else if (assessment.observed) {
            // A visible but unaligned position ends the accepted hold immediately.
            currentSeconds = 0;
            lastValidTime = null;
            interruptionCounted = false;
            previousFrameValid = false;
        } else {
            previousFrameValid = false;
            if (lastValidTime !== null && time - lastValidTime > PLANK_THRESHOLDS.graceSeconds) {
                if (!interruptionCounted) trackingInterruptions += 1;
                interruptionCounted = true;
                currentSeconds = 0;
                lastValidTime = null;
            }
        }
        lastObservedTime = time;
    }

    const measuredSessionSeconds = Number.isFinite(sessionDuration)
        ? Math.max(0, sessionDuration)
        : (lastObservedTime ?? 0);
    const trailingGap = lastObservedTime !== null ? measuredSessionSeconds - lastObservedTime : measuredSessionSeconds;
    const trailingTrackingLost = frames.length > 0 && trailingGap > PLANK_THRESHOLDS.graceSeconds;
    if (trailingTrackingLost && !interruptionCounted) {
        trackingInterruptions += 1;
        currentSeconds = 0;
    }

    const trackingStatus = trailingTrackingLost
        ? "tracking-lost"
        : lastAssessment?.observed
            ? (lastAssessment.valid ? "valid-hold" : "position-adjustment")
            : "tracking-lost";
    const currentStatus = finalized && validSeconds > 0 ? "hold-completed" : trackingStatus;
    const feedback = [];
    if (alignmentObservations) {
        feedback.push(`${alignedObservations} of ${alignmentObservations} visible alignment observations met the current 2D hold rule.`);
        feedback.push(`Mean normalized body-line deviation: ${mean(deviations).toFixed(2)}; maximum: ${Math.max(...deviations).toFixed(2)}.`);
    } else {
        feedback.push("No shoulder-hip-ankle alignment observations were available.");
    }
    if (trackingInterruptions) feedback.push(`Tracking was interrupted ${trackingInterruptions} time${trackingInterruptions === 1 ? "" : "s"}; time across those gaps was excluded.`);
    if (trackingStatus === "tracking-lost") feedback.push("Tracking lost; the unobserved portion was not counted as a hold.");
    else if (trackingStatus === "position-adjustment") feedback.push("Position adjustment detected; unaligned intervals were not counted.");
    if (currentStatus === "hold-completed") feedback.push("Hold completed. This is a 2D pose estimate, not a medical or safety assessment.");

    return {
        validSeconds,
        currentSeconds,
        bestSeconds,
        sessionSeconds: measuredSessionSeconds,
        trackingInterruptions,
        alignmentObservations,
        alignedObservations,
        meanBodyLineDeviation: mean(deviations),
        maxBodyLineDeviation: deviations.length ? Math.max(...deviations) : null,
        meanTrackingConfidence: mean(confidenceValues),
        status: currentStatus,
        trackingStatus,
        assessment: lastAssessment,
        feedback
    };
}
