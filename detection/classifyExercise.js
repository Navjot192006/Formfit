import { calculateAngle } from "../geometry/calculateAngle.js";
import { EXERCISES } from "../constants.js";

// Experimental, rule-based temporal recognizer. These rules produce candidates,
// not calibrated probabilities. Every candidate requires user confirmation.
export const EXERCISE_CLASSIFIER_METHOD = "temporal-pose-rules-v2";
export const CLASSIFIER_MIN_DURATION_SECONDS = 1.5;
export const CLASSIFIER_MAX_SAMPLES = 240;
export const CLASSIFIER_SAMPLE_INTERVAL_SECONDS = 0.12;
export const EXERCISE_CLASSIFIER_RULES = Object.freeze({
    quality: Object.freeze({ minVisibleRatio: 0.5, minVisibleFrames: 8, maxTrackingGapSeconds: 0.85 }),
    pushUp: Object.freeze({ horizontalBodyFraction: 0.55, elbowAngleRange: 28 }),
    plank: Object.freeze({ horizontalBodyFraction: 0.65, maxElbowAngleRange: 20, minHoldSeconds: 2.5 }),
    lunge: Object.freeze({ minKneeAngleRange: 28, minSideAsymmetry: 18 }),
    squat: Object.freeze({ minKneeAngleRange: 28, minHipAngleRange: 20, maxSideAsymmetry: 30 }),
    deadlift: Object.freeze({
        minHipAngleRange: 32,
        minTorsoTiltRange: 12,
        clearHingeTorsoRange: 20,
        clearHingeHipToKneeRatio: 1.25
    }),
    bicepCurl: Object.freeze({ minElbowAngleRange: 32, maxShoulderAngleRange: 38, maxOverheadFraction: 0.28 }),
    shoulderPress: Object.freeze({ minElbowAngleRange: 28, minOverheadFraction: 0.2, minShoulderAngleRange: 22 })
});

const KEYPOINTS = {
    left: { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 },
    right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 }
};
const CORE_KEYPOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const MIN_LANDMARK_VISIBILITY = 0.45;
const EXERCISE_IDS = new Set(EXERCISES.map(({ id }) => id));

function visible(point) {
    return point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
        Number(point.visibility ?? point.presence ?? 1) >= MIN_LANDMARK_VISIBILITY;
}

function angleAt(frame, name, a, b, c) {
    const stored = frame?.angles?.[name];
    if (Number.isFinite(stored)) return stored;
    const points = frame?.landmarks;
    if (!visible(points?.[a]) || !visible(points?.[b]) || !visible(points?.[c])) return null;
    return calculateAngle(points[a], points[b], points[c]);
}

function mean(values) {
    const valid = values.filter(Number.isFinite);
    return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}

function range(values) {
    const valid = values.filter(Number.isFinite);
    return valid.length ? Math.max(...valid) - Math.min(...valid) : null;
}

function percentile(values, fraction) {
    const valid = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!valid.length) return null;
    return valid[Math.round((valid.length - 1) * fraction)];
}

function directionChanges(values, minimumChange) {
    if (!values.length) return 0;
    let direction = 0;
    let anchor = values[0];
    let changes = 0;
    for (let index = 1; index < values.length; index += 1) {
        const value = values[index];
        if (direction === 0) {
            if (value - anchor >= minimumChange) direction = 1;
            else if (anchor - value >= minimumChange) direction = -1;
            continue;
        }
        if (direction > 0) {
            if (value > anchor) anchor = value;
            else if (anchor - value >= minimumChange) {
                changes += 1;
                direction = -1;
                anchor = value;
            }
        } else if (value < anchor) anchor = value;
        else if (value - anchor >= minimumChange) {
            changes += 1;
            direction = 1;
            anchor = value;
        }
    }
    return changes;
}

function averageSpeed(rows, key) {
    const speeds = [];
    for (let index = 1; index < rows.length; index += 1) {
        const before = rows[index - 1];
        const after = rows[index];
        const elapsed = after.time - before.time;
        if (!Number.isFinite(elapsed) || elapsed <= 0 || elapsed > 0.85 ||
            !Number.isFinite(before[key]) || !Number.isFinite(after[key])) continue;
        speeds.push(Math.abs(after[key] - before[key]) / elapsed);
    }
    return mean(speeds);
}

function frameFeature(frame) {
    const points = frame?.landmarks;
    if (!Array.isArray(points) || points.length < 33) return null;
    const visibleCount = CORE_KEYPOINTS.filter((index) => visible(points[index])).length;
    if (visibleCount < 7) return null;

    const left = KEYPOINTS.left;
    const right = KEYPOINTS.right;
    const leftKnee = angleAt(frame, "leftKnee", left.hip, left.knee, left.ankle);
    const rightKnee = angleAt(frame, "rightKnee", right.hip, right.knee, right.ankle);
    const leftHip = angleAt(frame, "leftHip", left.shoulder, left.hip, left.knee);
    const rightHip = angleAt(frame, "rightHip", right.shoulder, right.hip, right.knee);
    const leftElbow = angleAt(frame, "leftElbow", left.shoulder, left.elbow, left.wrist);
    const rightElbow = angleAt(frame, "rightElbow", right.shoulder, right.elbow, right.wrist);
    const leftShoulder = angleAt(frame, "leftShoulder", left.hip, left.shoulder, left.elbow);
    const rightShoulder = angleAt(frame, "rightShoulder", right.hip, right.shoulder, right.elbow);

    const visibleSides = [left, right].filter((side) => visible(points[side.shoulder]) && visible(points[side.hip]));
    const torsoTilt = mean(visibleSides.map((side) => {
        const shoulder = points[side.shoulder];
        const hip = points[side.hip];
        return Math.abs(Math.atan2(hip.x - shoulder.x, hip.y - shoulder.y) * 180 / Math.PI);
    }));

    const shoulder = mean([left, right].filter((side) => visible(points[side.shoulder])).map((side) => points[side.shoulder].y));
    const hip = mean([left, right].filter((side) => visible(points[side.hip])).map((side) => points[side.hip].y));
    const ankle = mean([left, right].filter((side) => visible(points[side.ankle])).map((side) => points[side.ankle].y));
    const shoulderX = mean([left, right].filter((side) => visible(points[side.shoulder])).map((side) => points[side.shoulder].x));
    const ankleX = mean([left, right].filter((side) => visible(points[side.ankle])).map((side) => points[side.ankle].x));
    const bodyHeight = Math.max(0.05, Math.hypot((ankleX ?? 0) - (shoulderX ?? 0), (ankle ?? 0) - (shoulder ?? 0)));
    const lineAngleFromHorizontal = shoulderX == null || ankleX == null || shoulder == null || ankle == null
        ? null
        : Math.abs(Math.atan2(ankle - shoulder, ankleX - shoulderX) * 180 / Math.PI) % 180;
    const normalizedHipY = hip == null || bodyHeight <= 0 ? null : hip / bodyHeight;
    const wristsAboveShoulder = [left, right].filter((side) =>
        visible(points[side.wrist]) && visible(points[side.shoulder]) &&
        points[side.wrist].y < points[side.shoulder].y - 0.025
    ).length;

    return {
        time: Number.isFinite(frame.time) ? frame.time : null,
        visibleRatio: visibleCount / CORE_KEYPOINTS.length,
        knee: mean([leftKnee, rightKnee]),
        kneeAsymmetry: Number.isFinite(leftKnee) && Number.isFinite(rightKnee) ? Math.abs(leftKnee - rightKnee) : null,
        hipAngle: mean([leftHip, rightHip]),
        elbow: mean([leftElbow, rightElbow]),
        shoulderAngle: mean([leftShoulder, rightShoulder]),
        torsoTilt,
        lineAngleFromHorizontal,
        normalizedHipY,
        wristsAboveShoulder: wristsAboveShoulder / 2
    };
}

function sampleFrames(frames) {
    if (!Array.isArray(frames)) return [];
    const sorted = frames.filter((frame) => frame && Number.isFinite(frame.time)).slice().sort((a, b) => a.time - b.time);
    if (sorted.length <= CLASSIFIER_MAX_SAMPLES) {
        const sampled = [];
        for (const frame of sorted) {
            if (!sampled.length || frame.time - sampled.at(-1).time >= CLASSIFIER_SAMPLE_INTERVAL_SECONDS * 0.65) {
                sampled.push(frame);
            }
        }
        return sampled;
    }
    const first = sorted[0].time;
    const last = sorted.at(-1).time;
    const step = (last - first) / (CLASSIFIER_MAX_SAMPLES - 1);
    const sampled = [];
    let cursor = 0;
    for (let index = 0; index < CLASSIFIER_MAX_SAMPLES; index += 1) {
        const target = first + index * step;
        while (cursor + 1 < sorted.length && sorted[cursor + 1].time < target) cursor += 1;
        sampled.push(sorted[cursor]);
    }
    return [...new Map(sampled.map((frame) => [frame.time, frame])).values()];
}

export function extractTemporalExerciseFeatures(frames) {
    const sampled = sampleFrames(frames);
    const rows = sampled.map(frameFeature);
    const usable = rows.filter(Boolean);
    const start = sampled[0]?.time;
    const end = sampled.at(-1)?.time;
    const durationSeconds = Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
    const maxFrameGapSeconds = sampled.slice(1).reduce((max, frame, index) =>
        Math.max(max, frame.time - sampled[index].time), 0);
    const validRatio = sampled.length ? usable.length / sampled.length : 0;
    const list = (key) => usable.map((row) => row[key]).filter(Number.isFinite);
    const elbow = list("elbow");
    const shoulder = list("shoulderAngle");
    const knee = list("knee");
    const hipAngle = list("hipAngle");
    const hipY = list("normalizedHipY");
    const kneeAsymmetry = list("kneeAsymmetry");
    const torsoTilt = list("torsoTilt");
    const lineAngles = list("lineAngleFromHorizontal");
    const wristAbove = list("wristsAboveShoulder");
    const usableWithTime = usable.filter((row) => Number.isFinite(row.time));
    return {
        sampledFrames: sampled.length,
        validFrames: usable.length,
        validRatio,
        durationSeconds,
        maxFrameGapSeconds,
        elbowRange: range(elbow),
        elbowLow: percentile(elbow, 0.1),
        elbowHigh: percentile(elbow, 0.9),
        elbowDirectionChanges: directionChanges(elbow, 4),
        meanElbowAngularSpeed: averageSpeed(usableWithTime, "elbow"),
        shoulderAngleRange: range(shoulder),
        shoulderAngleHigh: percentile(shoulder, 0.8),
        kneeRange: range(knee),
        kneeDirectionChanges: directionChanges(knee, 4),
        kneeAsymmetryMean: mean(kneeAsymmetry),
        hipAngleRange: range(hipAngle),
        hipDirectionChanges: directionChanges(hipAngle, 4),
        meanHipAngularSpeed: averageSpeed(usableWithTime, "hipAngle"),
        hipMotion: range(hipY),
        torsoTiltRange: range(torsoTilt),
        torsoTiltMean: mean(torsoTilt),
        horizontalBodyFraction: lineAngles.length ? lineAngles.filter((angle) => angle <= 28 || angle >= 152).length / lineAngles.length : 0,
        wristAboveShoulderFraction: mean(wristAbove)
    };
}

function candidatesForFeatures(features) {
    const candidates = [];
    const add = (exercise, evidence) => candidates.push({ exercise, evidence });
    const f = features;
    const rules = EXERCISE_CLASSIFIER_RULES;
    if (f.horizontalBodyFraction >= rules.pushUp.horizontalBodyFraction && f.elbowRange >= rules.pushUp.elbowAngleRange && f.elbowDirectionChanges >= 1) {
        add("push-up", ["The body stays near horizontal", "The elbows move through a visible range"]);
    }
    if (f.horizontalBodyFraction >= rules.plank.horizontalBodyFraction && f.elbowRange < rules.plank.maxElbowAngleRange && f.durationSeconds >= rules.plank.minHoldSeconds &&
        Number.isFinite(f.elbowLow) && f.elbowLow >= 45 && f.elbowHigh <= 180) {
        add("plank", ["The body stays near horizontal", "The elbow position stays mostly steady during the hold"]);
    }
    if (f.kneeRange >= rules.lunge.minKneeAngleRange && f.kneeAsymmetryMean >= rules.lunge.minSideAsymmetry && f.kneeDirectionChanges >= 1) {
        add("lunge", ["The knee angles move unevenly from side to side", "The knees show a repeated or sustained bend"]);
    }
    if (f.kneeRange >= rules.squat.minKneeAngleRange && f.hipAngleRange >= rules.squat.minHipAngleRange && f.kneeDirectionChanges >= 1 && f.kneeAsymmetryMean < rules.squat.maxSideAsymmetry && f.hipMotion >= 0.025 &&
        (f.torsoTiltMean ?? 0) < 65) {
        add("squat", ["Both knees and hips show movement", "The two knee angles remain relatively similar"]);
    }
    if (f.hipAngleRange >= rules.deadlift.minHipAngleRange && f.hipDirectionChanges >= 1 && f.torsoTiltRange >= rules.deadlift.minTorsoTiltRange &&
        (f.kneeRange < 42 || f.hipAngleRange >= f.kneeRange * 1.15)) {
        add("deadlift", ["The hip angle and torso inclination change through a hinge-like sequence", "Hip-angle excursion exceeds or leads knee-angle excursion"]);
    }

    // A hip-dominant hinge can satisfy the broad Squat ranges too. When the
    // relative hip/knee excursion and torso change both support a hinge, keep
    // the deadlift candidate instead of returning a misleading Squat/Deadlift
    // ambiguity. This remains a conservative, unvalidated rule candidate.
    const deadlift = candidates.find((candidate) => candidate.exercise === "deadlift");
    const kneeRange = Number.isFinite(f.kneeRange) ? f.kneeRange : Number.POSITIVE_INFINITY;
    const clearHinge = deadlift && f.torsoTiltRange >= rules.deadlift.clearHingeTorsoRange &&
        (kneeRange < 42 || f.hipAngleRange >= kneeRange * rules.deadlift.clearHingeHipToKneeRatio);
    if (clearHinge) {
        const squatIndex = candidates.findIndex((candidate) => candidate.exercise === "squat");
        if (squatIndex !== -1) {
            candidates.splice(squatIndex, 1);
            deadlift.evidence.push("The combined hip, knee and torso pattern favors a hinge over a squat in this clip");
        }
    }
    if (f.horizontalBodyFraction < 0.35 && f.elbowRange >= rules.bicepCurl.minElbowAngleRange && f.elbowDirectionChanges >= 1 &&
        (f.shoulderAngleRange ?? 0) < rules.bicepCurl.maxShoulderAngleRange &&
        f.wristAboveShoulderFraction < rules.bicepCurl.maxOverheadFraction && (f.kneeRange ?? 0) < 30) {
        add("bicep-curl", ["The elbows move while the shoulders stay comparatively steady", "The wrists do not spend much time overhead"]);
    }
    if (f.elbowRange >= rules.shoulderPress.minElbowAngleRange && f.elbowDirectionChanges >= 1 &&
        f.wristAboveShoulderFraction >= rules.shoulderPress.minOverheadFraction &&
        (f.shoulderAngleRange ?? 0) >= rules.shoulderPress.minShoulderAngleRange && (f.shoulderAngleHigh ?? 0) >= 105) {
        add("shoulder-press", ["The wrists reach above shoulder level", "The shoulders and elbows move through a press-like range"]);
    }
    return candidates;
}

function candidateInWindow(frames) {
    const features = extractTemporalExerciseFeatures(frames);
    if (features.validFrames < 9 || features.durationSeconds < 2.2 || features.validRatio < 0.65) return null;
    const candidates = candidatesForFeatures(features);
    return candidates.length === 1 ? candidates[0].exercise : null;
}

function detectMultipleExercises(frames) {
    if (frames.length < 28) return [];
    const start = frames[0].time;
    const end = frames.at(-1).time;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 6) return [];
    const midpoint = start + (end - start) / 2;
    const first = frames.filter((frame) => frame.time <= midpoint);
    const second = frames.filter((frame) => frame.time > midpoint);
    const firstCandidate = candidateInWindow(first);
    const secondCandidate = candidateInWindow(second);
    return firstCandidate && secondCandidate && firstCandidate !== secondCandidate
        ? [firstCandidate, secondCandidate] : [];
}

function result(status, features, candidates = [], reason) {
    return {
        status,
        predictedExercise: status === "candidate-needs-confirmation" ? candidates[0].exercise : null,
        confidence: null,
        calibrated: false,
        method: EXERCISE_CLASSIFIER_METHOD,
        candidates,
        sampledFrames: features.sampledFrames,
        validFrames: features.validFrames,
        reason
    };
}

export function classifyExerciseSequence(frames) {
    const features = extractTemporalExerciseFeatures(frames);
    if (features.sampledFrames < 8 || features.durationSeconds < CLASSIFIER_MIN_DURATION_SECONDS) {
        return result("insufficient-input", features, [], "Record a longer clip with continuous movement.");
    }
    if (features.validRatio < EXERCISE_CLASSIFIER_RULES.quality.minVisibleRatio ||
        features.validFrames < EXERCISE_CLASSIFIER_RULES.quality.minVisibleFrames) {
        return result("insufficient-body-visibility", features, [], "Too few sampled frames contained a clearly visible body pose.");
    }
    if (features.maxFrameGapSeconds > EXERCISE_CLASSIFIER_RULES.quality.maxTrackingGapSeconds) {
        return result("poor-quality-video", features, [], "Pose tracking disappeared for a long gap in the clip.");
    }
    const multiple = detectMultipleExercises(sampleFrames(frames));
    if (multiple.length) {
        return result("multiple-exercises-detected", features, multiple.map((exercise) => ({
            exercise,
            evidence: ["A different movement pattern was found in a separate part of the clip"]
        })), "Trim the video to one exercise for a single-exercise report.");
    }
    const candidates = candidatesForFeatures(features);
    if (candidates.length > 1) {
        return result("ambiguous", features, candidates, "More than one movement pattern fits these 2D landmarks.");
    }
    if (candidates.length === 1) {
        return result("candidate-needs-confirmation", features, candidates, "This is an experimental pattern match, not a trained or validated prediction.");
    }
    return result("unknown-exercise", features, [], "No supported exercise pattern was clear enough to suggest.");
}

export function buildLabeledPoseSample(frames, exercise, {
    source = "upload", recordingId = "", groupId = "", view = "unknown",
    lighting = "unknown", cycleQuality = "unknown"
} = {}) {
    if (!EXERCISE_IDS.has(exercise) && !["unknown", "multiple"].includes(exercise)) {
        throw new RangeError("Choose one of the supported exercise labels, Unknown, or Multiple exercises.");
    }
    const sampled = sampleFrames(frames);
    if (!sampled.length) throw new RangeError("No timestamped pose frames are available to export.");
    const sampleId = recordingId || globalThis.crypto?.randomUUID?.() || `sample-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return {
        schemaVersion: 1,
        method: EXERCISE_CLASSIFIER_METHOD,
        recordingId: sampleId,
        source: source === "camera" ? "camera" : "upload",
        label: exercise,
        groupId: String(groupId).trim().slice(0, 80),
        view: ["side", "front", "three-quarter", "unknown"].includes(view) ? view : "unknown",
        lighting: ["bright", "normal", "dim", "unknown"].includes(lighting) ? lighting : "unknown",
        cycleQuality: ["complete", "incomplete", "occluded", "unknown"].includes(cycleQuality) ? cycleQuality : "unknown",
        frames: sampled.map((frame) => ({
            time: frame.time,
            landmarks: frame.landmarks.map((point) => ({
                x: Number.isFinite(point?.x) ? point.x : null,
                y: Number.isFinite(point?.y) ? point.y : null,
                z: Number.isFinite(point?.z) ? point.z : null,
                visibility: Number.isFinite(point?.visibility) ? point.visibility : null
            }))
        }))
    };
}
