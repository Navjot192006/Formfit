import { EXERCISE_NAMES } from "./constants.js";

export const EXERCISE_REP_MEASUREMENTS = {
    "push-up": [
        ["topElbowAngle", "Top elbow angle", "degrees"], ["bottomElbowAngle", "Bottom elbow angle", "degrees"],
        ["bottomShoulderAngle", "Bottom shoulder angle", "degrees"], ["elbowAngleRange", "Elbow angle range", "degrees"],
        ["meanBodyLineDeviation", "Mean body-line deviation", "ratio"], ["maxBodyLineDeviation", "Maximum body-line deviation", "ratio"],
        ["descentDurationSeconds", "Lowering duration", "seconds"], ["ascentDurationSeconds", "Rising duration", "seconds"],
        ["trackingConfidence", "Tracking confidence", "percent"]
    ],
    lunge: [
        ["frontKneeAngleAtStart", "Front knee at start", "degrees"], ["frontKneeAngleAtBottom", "Front knee at bottom", "degrees"],
        ["rearKneeAngleAtBottom", "Rear knee at bottom", "degrees"], ["hipAngleMinimum", "Minimum hip angle", "degrees"],
        ["hipAngleMaximum", "Maximum hip angle", "degrees"], ["torsoInclinationAtStart", "Torso inclination at start", "degrees"],
        ["torsoInclinationAtBottom", "Torso inclination at bottom", "degrees"], ["torsoInclinationChange", "Torso inclination change", "degrees"],
        ["descentDurationSeconds", "Descent duration", "seconds"], ["ascentDurationSeconds", "Return duration", "seconds"],
        ["trackingConfidence", "Tracking confidence", "percent"]
    ],
    deadlift: [
        ["startHipAngle", "Hip angle at start", "degrees"], ["lockoutHipAngle", "Hip angle at lockout", "degrees"],
        ["minimumHipAngle", "Minimum hip angle", "degrees"], ["maximumHipAngle", "Maximum hip angle", "degrees"],
        ["startKneeAngle", "Knee angle at start", "degrees"], ["minimumKneeAngle", "Minimum knee angle", "degrees"], ["maximumKneeAngle", "Maximum knee angle", "degrees"],
        ["torsoInclinationAtStart", "Torso inclination at start", "degrees"], ["torsoInclinationAtLockout", "Torso inclination at lockout", "degrees"],
        ["torsoInclinationChange", "Torso inclination change", "degrees"], ["liftingDurationSeconds", "Lifting duration", "seconds"],
        ["loweringDurationSeconds", "Lowering duration", "seconds"], ["pauseDurationSeconds", "Lockout pause", "seconds"],
        ["trackingConfidence", "Mean landmark visibility score", "percent"]
    ],
    "shoulder-press": [
        ["leftBottomElbowAngle", "Left bottom elbow angle", "degrees"], ["rightBottomElbowAngle", "Right bottom elbow angle", "degrees"],
        ["leftTopElbowAngle", "Left top elbow angle", "degrees"], ["rightTopElbowAngle", "Right top elbow angle", "degrees"],
        ["leftShoulderAngleAtTop", "Left shoulder angle at top", "degrees"], ["rightShoulderAngleAtTop", "Right shoulder angle at top", "degrees"],
        ["leftArmElevationMax", "Left arm elevation", "degrees"], ["rightArmElevationMax", "Right arm elevation", "degrees"],
        ["topElbowAngleDifference", "Top elbow-angle difference", "degrees"], ["armElevationDifference", "Arm-elevation difference", "degrees"],
        ["pressingDurationSeconds", "Pressing duration", "seconds"], ["loweringDurationSeconds", "Lowering duration", "seconds"],
        ["trackingConfidence", "Tracking confidence", "percent"]
    ]
};

export const EXERCISE_WORKOUT_MEASUREMENTS = {
    "push-up": [
        ["completedReps", "Completed repetitions", "count"], ["meanElbowAngleRange", "Mean elbow angle range", "degrees"],
        ["meanBodyLineDeviation", "Mean body-line deviation", "ratio"], ["meanTrackingConfidence", "Tracking confidence", "percent"],
        ["sessionSeconds", "Session duration", "seconds"]
    ],
    lunge: [
        ["leftReps", "Left-leg repetitions", "count"], ["rightReps", "Right-leg repetitions", "count"],
        ["meanFrontKneeAngle", "Mean front-knee angle at bottom", "degrees"], ["meanHipAngle", "Mean minimum hip angle", "degrees"],
        ["meanTrackingConfidence", "Tracking confidence", "percent"], ["sessionSeconds", "Session duration", "seconds"]
    ],
    deadlift: [
        ["completedReps", "Completed repetitions", "count"], ["meanHipAngleRange", "Mean hip-angle range", "degrees"],
        ["meanKneeAngleRange", "Mean knee-angle range", "degrees"], ["meanTorsoInclinationChange", "Mean torso-inclination change", "degrees"],
        ["meanLiftingDuration", "Mean lifting duration", "seconds"], ["meanLoweringDuration", "Mean lowering duration", "seconds"],
        ["meanTrackingConfidence", "Mean landmark visibility score", "percent"],
        ["meanPauseDuration", "Mean lockout pause", "seconds"], ["cameraViewStatus", "Camera view advisory", "view-status"]
    ],
    "shoulder-press": [
        ["completedReps", "Completed repetitions", "count"], ["meanLeftTopElbowAngle", "Mean left top elbow angle", "degrees"],
        ["meanRightTopElbowAngle", "Mean right top elbow angle", "degrees"], ["meanTopElbowAngleDifference", "Mean top elbow-angle difference", "degrees"],
        ["meanArmElevationDifference", "Mean arm-elevation difference", "degrees"],
        ["meanPressingDuration", "Mean pressing duration", "seconds"], ["meanLoweringDuration", "Mean lowering duration", "seconds"],
        ["meanTrackingConfidence", "Tracking confidence", "percent"]
    ],
    plank: [
        ["validHoldSeconds", "Valid hold duration", "seconds"], ["bestHoldSeconds", "Best uninterrupted hold", "seconds"],
        ["sessionSeconds", "Session duration", "seconds"], ["trackingInterruptions", "Tracking interruptions", "count"],
        ["alignmentObservations", "Alignment observations", "count"], ["alignedObservations", "Aligned observations", "count"],
        ["meanBodyLineDeviation", "Mean body-line deviation", "ratio"], ["maxBodyLineDeviation", "Maximum body-line deviation", "ratio"],
        ["meanTrackingConfidence", "Tracking confidence", "percent"]
    ]
};

export function formatExerciseMeasurement(value, format) {
    if (format === "view-status") {
        return ({
            "side-profile-likely": "Side profile likely (rough 2D estimate)",
            "front-or-diagonal-possible": "Front or diagonal view may limit 2D angles",
            "view-unclear": "View unclear; try a side profile",
            "view-unavailable": "Not enough landmarks to estimate view"
        })[value] || "Not measured";
    }
    if (typeof value !== "number" || !Number.isFinite(value)) return "Not measured";
    if (format === "count") return String(Math.round(value));
    if (format === "degrees") return `${value.toFixed(1)}°`;
    if (format === "ratio") return value.toFixed(3);
    if (format === "percent") return `${Math.round(value)}%`;
    if (format === "seconds") return `${value.toFixed(2)} s`;
    return String(value);
}

export function getExerciseWorkoutMeasurements(exercise, details = {}) {
    return (EXERCISE_WORKOUT_MEASUREMENTS[exercise] || []).map(([key, label, format]) => ({
        key, label, value: details?.[key], format, display: formatExerciseMeasurement(details?.[key], format)
    }));
}

export function getExerciseRepMeasurements(exercise, rep = {}) {
    return (EXERCISE_REP_MEASUREMENTS[exercise] || []).map(([key, label, format]) => ({
        key, label, value: rep?.metrics?.[key], format, display: formatExerciseMeasurement(rep?.metrics?.[key], format)
    }));
}
export function getClassificationSummary(details = {}) {
    const classification = details?.classification;
    if (!classification || typeof classification !== "object") return null;
    const confirmedName = EXERCISE_NAMES[classification.confirmedExercise] || "exercise";
    if (classification.method === "manual-selection" || classification.status === "manual-selection") {
        return { label: "Manually selected", note: `${confirmedName} was selected manually.` };
    }
    const predictedName = EXERCISE_NAMES[classification.predictedExercise] || null;
    if (!predictedName) {
        return { label: "Manual fallback", note: `Recognition did not return one clear candidate; the user selected ${confirmedName}.` };
    }
    return classification.manuallyCorrected
        ? { label: "Corrected by user", note: `The suggestion${predictedName ? ` of ${predictedName}` : ""} was corrected to ${confirmedName}. Recognition is experimental and uncalibrated.` }
        : { label: "Confirmed by user", note: `${confirmedName} was suggested by an experimental movement recognizer and confirmed by the user. No confidence percentage was measured.` };
}
