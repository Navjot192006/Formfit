import fs from "node:fs/promises";
import { detectBicepCurlReps } from "../detection/detectBicepCurlReps.js";
import { classifyExerciseSequence } from "../detection/classifyExercise.js";
import { analyzeExpandedExercise } from "../detection/exercises/index.js";
import { detectSquatReps } from "../detection/detectSquatReps.js";
import { calculateExerciseAnalysisMetrics, validateRecognitionDataset } from "../detection/classifierMetrics.js";

const inputPath = process.argv[2];
if (!inputPath) {
    console.error("Usage: node tools/evaluate-exercise-classifier.mjs <dataset-manifest.json>");
    process.exitCode = 2;
} else {
    try {
        const manifest = validateRecognitionDataset(JSON.parse(await fs.readFile(inputPath, "utf8")));
        const records = manifest.samples.map((sample) => {
            const result = classifyExerciseSequence(sample.frames);
            const predicted = result.status === "multiple-exercises-detected"
                ? "multiple" : result.predictedExercise || "unknown";
            const record = {
                sampleId: sample.sampleId,
                actual: sample.label,
                predicted,
                status: result.status
            };

            if (sample.label === "plank") {
                const endTime = sample.frames.at(-1)?.time || 0;
                const hold = analyzeExpandedExercise("plank", sample.frames, {
                    sessionDuration: endTime,
                    finalized: true
                }).summary;
                record.expectedHoldSeconds = sample.expected.holdSeconds;
                record.predictedHoldSeconds = Number.isFinite(hold.bestSeconds) ? hold.bestSeconds : null;
            } else if (["squat", "bicep-curl", "push-up", "lunge", "deadlift", "shoulder-press"].includes(sample.label)) {
                let reps;
                if (sample.label === "squat") reps = detectSquatReps(sample.frames);
                else if (sample.label === "bicep-curl") reps = detectBicepCurlReps(sample.frames);
                else reps = analyzeExpandedExercise(sample.label, sample.frames).reps;
                record.expectedRepetitions = sample.expected.repetitions;
                record.predictedRepetitions = Array.isArray(reps) ? reps.length : null;
            }
            return record;
        });
        const groupCount = new Set(manifest.samples.map(({ groupId }) => groupId)).size;
        console.log(JSON.stringify({
            classifier: "temporal-pose-rules-v2 (experimental; not trained)",
            datasetName: manifest.datasetName || null,
            totalSamples: manifest.samples.length,
            distinctGroups: groupCount,
            metrics: calculateExerciseAnalysisMetrics(records),
            note: manifest.samples.length
                ? "Metrics describe only this curated dataset and these recorded conditions. Candidate predictions require user confirmation; no real-world accuracy is implied."
                : "No labelled samples were supplied. No accuracy or error estimate is available."
        }, null, 2));
    } catch (error) {
        console.error(`Could not evaluate exercise samples: ${error.message}`);
        process.exitCode = 1;
    }
}
