import { detectPushUpReps, assessPushUpFrame } from "./pushUp.js";
import { detectLungeReps, assessLungeFrame } from "./lunge.js";
import { detectDeadliftReps, assessDeadliftFrame, assessDeadliftView } from "./deadlift.js";
import { detectShoulderPressReps, assessShoulderPressFrame } from "./shoulderPress.js";
import { analyzePlankHold, assessPlankFrame } from "./plank.js";
import { mean } from "./shared.js";

export const EXPANDED_EXERCISES = {
    "push-up": { detect: detectPushUpReps, assess: assessPushUpFrame, mode: "reps" },
    lunge: { detect: detectLungeReps, assess: assessLungeFrame, mode: "reps" },
    deadlift: { detect: detectDeadliftReps, assess: assessDeadliftFrame, mode: "reps" },
    "shoulder-press": { detect: detectShoulderPressReps, assess: assessShoulderPressFrame, mode: "reps" },
    plank: { detect: null, assess: assessPlankFrame, summarize: analyzePlankHold, mode: "hold" }
};

function averageRepMetric(reps, key) {
    return mean(reps.map((rep) => rep.metrics?.[key]));
}

function repSummary(exercise, reps, sessionSeconds, frames = []) {
    const details = { sessionSeconds, completedReps: reps.length };
    if (exercise === "push-up") {
        Object.assign(details, {
            meanElbowAngleRange: averageRepMetric(reps, "elbowAngleRange"),
            meanBodyLineDeviation: averageRepMetric(reps, "meanBodyLineDeviation"),
            meanTrackingConfidence: averageRepMetric(reps, "trackingConfidence")
        });
    } else if (exercise === "lunge") {
        Object.assign(details, {
            leftReps: reps.filter((rep) => rep.side === "left").length,
            rightReps: reps.filter((rep) => rep.side === "right").length,
            meanFrontKneeAngle: averageRepMetric(reps, "frontKneeAngleAtBottom"),
            meanHipAngle: averageRepMetric(reps, "hipAngleMinimum"),
            meanTrackingConfidence: averageRepMetric(reps, "trackingConfidence")
        });
    } else if (exercise === "deadlift") {
        const viewAssessment = assessDeadliftView(frames);
        Object.assign(details, {
            meanHipAngleRange: mean(reps.map((rep) => Number.isFinite(rep.metrics?.minimumHipAngle) && Number.isFinite(rep.metrics?.maximumHipAngle)
                ? rep.metrics.maximumHipAngle - rep.metrics.minimumHipAngle : null)),
            meanKneeAngleRange: mean(reps.map((rep) => Number.isFinite(rep.metrics?.minimumKneeAngle) && Number.isFinite(rep.metrics?.maximumKneeAngle)
                ? rep.metrics.maximumKneeAngle - rep.metrics.minimumKneeAngle : null)),
            meanTorsoInclinationChange: averageRepMetric(reps, "torsoInclinationChange"),
            meanLiftingDuration: averageRepMetric(reps, "liftingDurationSeconds"),
            meanLoweringDuration: averageRepMetric(reps, "loweringDurationSeconds"),
            meanPauseDuration: averageRepMetric(reps, "pauseDurationSeconds"),
            meanTrackingConfidence: averageRepMetric(reps, "trackingConfidence"),
            cameraViewStatus: viewAssessment.status
        });
    } else if (exercise === "shoulder-press") {
        Object.assign(details, {
            meanLeftTopElbowAngle: averageRepMetric(reps, "leftTopElbowAngle"),
            meanRightTopElbowAngle: averageRepMetric(reps, "rightTopElbowAngle"),
            meanTopElbowAngleDifference: averageRepMetric(reps, "topElbowAngleDifference"),
            meanArmElevationDifference: averageRepMetric(reps, "armElevationDifference"),
            meanPressingDuration: averageRepMetric(reps, "pressingDurationSeconds"),
            meanLoweringDuration: averageRepMetric(reps, "loweringDurationSeconds"),
            meanTrackingConfidence: averageRepMetric(reps, "trackingConfidence")
        });
    }
    return details;
}

export function analyzeExpandedExercise(exercise, frames, { sessionDuration = null, finalized = false } = {}) {
    const config = EXPANDED_EXERCISES[exercise];
    if (!config) throw new RangeError(`Unsupported expanded exercise: ${exercise}`);
    const duration = Number.isFinite(sessionDuration)
        ? Math.max(0, sessionDuration)
        : (frames.at(-1)?.time ?? 0);
    if (config.mode === "hold") {
        const summary = config.summarize(frames, { sessionDuration: duration, finalized });
        return {
            exercise,
            mode: "hold",
            reps: [],
            summary: {
                ...summary,
                details: {
                    sessionSeconds: summary.sessionSeconds,
                    validHoldSeconds: summary.validSeconds,
                    bestHoldSeconds: summary.bestSeconds,
                    trackingInterruptions: summary.trackingInterruptions,
                    alignmentObservations: summary.alignmentObservations,
                    alignedObservations: summary.alignedObservations,
                    meanBodyLineDeviation: summary.meanBodyLineDeviation,
                    maxBodyLineDeviation: summary.maxBodyLineDeviation,
                    meanTrackingConfidence: summary.meanTrackingConfidence
                }
            }
        };
    }
    const reps = config.detect(frames);
    return {
        exercise,
        mode: "reps",
        reps,
        summary: { repCount: reps.length, durationSeconds: duration, details: repSummary(exercise, reps, duration, frames) }
    };
}
