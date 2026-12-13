import { EXERCISES } from "../constants.js";

export const CLASSIFIER_EVALUATION_LABELS = [
    ...EXERCISES.map(({ id }) => id), "unknown", "multiple"
];
const EXERCISE_IDS = new Set(EXERCISES.map(({ id }) => id));

export function calculateClassifierMetrics(records) {
    const labels = CLASSIFIER_EVALUATION_LABELS;
    const confusionMatrix = Object.fromEntries(labels.map((actual) => [
        actual,
        Object.fromEntries(labels.map((predicted) => [predicted, 0]))
    ]));

    let correct = 0;
    for (const record of records) {
        if (!labels.includes(record.actual) || !labels.includes(record.predicted)) {
            throw new RangeError("Evaluation labels must be supported exercise IDs, unknown, or multiple.");
        }
        confusionMatrix[record.actual][record.predicted] += 1;
        if (record.actual === record.predicted) correct += 1;
    }

    const perClass = Object.fromEntries(labels.map((label) => {
        const truePositive = confusionMatrix[label][label];
        const actualCount = Object.values(confusionMatrix[label]).reduce((sum, count) => sum + count, 0);
        const predictedCount = labels.reduce((sum, actual) => sum + confusionMatrix[actual][label], 0);
        const precision = predictedCount ? truePositive / predictedCount : null;
        const recall = actualCount ? truePositive / actualCount : null;
        return [label, {
            precision,
            recall,
            f1: precision === null || recall === null || precision + recall === 0
                ? null : 2 * precision * recall / (precision + recall),
            support: actualCount
        }];
    }));

    return {
        count: records.length,
        accuracy: records.length ? correct / records.length : null,
        perClass,
        confusionMatrix
    };
}

const CAMERA_ANGLES = new Set(["front", "side", "three-quarter", "unknown"]);
const RECORDING_SOURCES = new Set(["upload", "camera"]);
const LIGHTING = new Set(["bright", "normal", "dim", "unknown"]);

function optionalBoundedNumber(value, label, min, max, integer = false) {
    if (value === undefined || value === null) return null;
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
        throw new RangeError(`${label} must be a ${integer ? "whole number" : "number"} from ${min} to ${max}.`);
    }
    return value;
}

export function validateRecognitionDataset(manifest) {
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || manifest.schemaVersion !== 1 || !Array.isArray(manifest.samples)) {
        throw new TypeError("Dataset must be a version 1 object containing a samples array.");
    }
    const ids = new Set();
    const samples = manifest.samples.map((sample, index) => {
        const label = `Sample ${index + 1}`;
        if (!sample || typeof sample !== "object" || Array.isArray(sample)) throw new TypeError(`${label} must be an object.`);
        if (typeof sample.sampleId !== "string" || !sample.sampleId.trim() || ids.has(sample.sampleId.trim())) {
            throw new TypeError(`${label} needs a unique, non-empty sampleId.`);
        }
        ids.add(sample.sampleId.trim());
        if (!CLASSIFIER_EVALUATION_LABELS.includes(sample.label)) throw new RangeError(`${label} has an unsupported exercise label.`);
        if (typeof sample.groupId !== "string" || !sample.groupId.trim()) throw new TypeError(`${label} needs an anonymous groupId.`);
        if (!CAMERA_ANGLES.has(sample.cameraAngle)) throw new RangeError(`${label} has an unsupported cameraAngle.`);
        if (!RECORDING_SOURCES.has(sample.source)) throw new RangeError(`${label} has an unsupported source.`);
        if (!sample.conditions || typeof sample.conditions !== "object" || Array.isArray(sample.conditions) || !LIGHTING.has(sample.conditions.lighting)) {
            throw new TypeError(`${label} needs recording conditions with a supported lighting value.`);
        }
        if (sample.conditions.note !== undefined && (typeof sample.conditions.note !== "string" || sample.conditions.note.length > 500)) {
            throw new TypeError(`${label} condition note must be text of at most 500 characters.`);
        }
        if (sample.videoFile !== undefined && (typeof sample.videoFile !== "string" || !sample.videoFile.trim() || sample.videoFile.includes("..") || sample.videoFile.startsWith("/") || sample.videoFile.includes("\\"))) {
            throw new TypeError(`${label} videoFile must be a safe relative path under the local videos directory.`);
        }
        if (!sample.expected || typeof sample.expected !== "object" || Array.isArray(sample.expected)) {
            throw new TypeError(`${label} needs expected ground-truth measurements.`);
        }
        const expected = {};
        if (sample.label === "plank") {
            expected.holdSeconds = optionalBoundedNumber(sample.expected.holdSeconds, `${label} expected holdSeconds`, 0, 86400);
            if (expected.holdSeconds === null || sample.expected.repetitions !== undefined) throw new TypeError(`${label} plank ground truth requires holdSeconds only.`);
        } else if (EXERCISE_IDS.has(sample.label)) {
            expected.repetitions = optionalBoundedNumber(sample.expected.repetitions, `${label} expected repetitions`, 0, 1000, true);
            if (expected.repetitions === null || sample.expected.holdSeconds !== undefined) throw new TypeError(`${label} requires repetitions and cannot include holdSeconds.`);
        }
        if (!Array.isArray(sample.frames) || !sample.frames.length) throw new TypeError(`${label} needs timestamped pose frames.`);
        for (const [frameIndex, frame] of sample.frames.entries()) {
            if (!Number.isFinite(frame?.time) || !Array.isArray(frame.landmarks) || frame.landmarks.length !== 33) {
                throw new TypeError(`${label} frame ${frameIndex + 1} must have a finite time and 33 landmarks.`);
            }
        }
        return { ...sample, sampleId: sample.sampleId.trim(), groupId: sample.groupId.trim(), expected };
    });
    return { ...manifest, samples };
}

function meanAbsoluteError(rows, expectedKey, predictedKey) {
    const errors = rows.filter((row) => Number.isFinite(row[expectedKey]) && Number.isFinite(row[predictedKey]))
        .map((row) => Math.abs(row[expectedKey] - row[predictedKey]));
    return { count: errors.length, meanAbsoluteError: errors.length ? errors.reduce((sum, value) => sum + value, 0) / errors.length : null };
}

export function calculateExerciseAnalysisMetrics(records) {
    if (!Array.isArray(records)) throw new TypeError("Evaluation records must be an array.");
    const labels = [...CLASSIFIER_EVALUATION_LABELS, "uncertain"];
    const confusionMatrix = Object.fromEntries(labels.map((actual) => [actual, Object.fromEntries(labels.map((predicted) => [predicted, 0]))]));
    let correct = 0;
    const issues = [];
    const normalized = records.map((record, index) => {
        if (!record || !CLASSIFIER_EVALUATION_LABELS.includes(record.actual)) throw new RangeError(`Record ${index + 1} has an unsupported actual label.`);
        const validPrediction = CLASSIFIER_EVALUATION_LABELS.includes(record.predicted);
        const predicted = validPrediction ? record.predicted : "uncertain";
        confusionMatrix[record.actual][predicted] += 1;
        const uncertain = predicted === "uncertain" || record.status !== "confirmed";
        const incorrect = predicted !== "uncertain" && record.actual !== predicted;
        if (predicted === record.actual) correct += 1;
        if (uncertain || incorrect) issues.push({ sampleId: record.sampleId || `record-${index + 1}`, actual: record.actual, predicted, status: record.status || "missing-prediction", uncertain, incorrect });
        return record;
    });
    const perExercise = Object.fromEntries(CLASSIFIER_EVALUATION_LABELS.map((label) => {
        const tp = confusionMatrix[label][label];
        const actual = Object.values(confusionMatrix[label]).reduce((sum, value) => sum + value, 0);
        const predicted = labels.reduce((sum, actualLabel) => sum + confusionMatrix[actualLabel][label], 0);
        const precision = predicted ? tp / predicted : null;
        const recall = actual ? tp / actual : null;
        return [label, { precision, recall, f1: precision === null || recall === null || precision + recall === 0 ? null : 2 * precision * recall / (precision + recall), support: actual }];
    }));
    return {
        count: records.length,
        accuracy: records.length ? correct / records.length : null,
        perExercise,
        confusionMatrix,
        incorrectOrUncertain: issues,
        repetitionCountError: meanAbsoluteError(normalized, "expectedRepetitions", "predictedRepetitions"),
        plankHoldDurationErrorSeconds: meanAbsoluteError(normalized, "expectedHoldSeconds", "predictedHoldSeconds")
    };
}
