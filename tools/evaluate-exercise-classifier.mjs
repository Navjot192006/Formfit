import crypto from "node:crypto";
import fs from "node:fs/promises";
import { classifyExerciseSequence } from "../detection/classifyExercise.js";
import { calculateClassifierMetrics, CLASSIFIER_EVALUATION_LABELS } from "../detection/classifierMetrics.js";

const inputPath = process.argv[2];
if (!inputPath) {
    console.error("Usage: node tools/evaluate-exercise-classifier.mjs <labelled-samples.json>");
    process.exitCode = 2;
} else {
    try {
        const samples = JSON.parse(await fs.readFile(inputPath, "utf8"));
        if (!Array.isArray(samples) || samples.length < 5) {
            throw new Error("The dataset must be a JSON array containing at least five labelled recordings.");
        }
        for (const [index, sample] of samples.entries()) {
            if (!CLASSIFIER_EVALUATION_LABELS.includes(sample?.label)) {
                throw new Error(`Sample ${index + 1} has an unsupported label.`);
            }
            if (typeof sample.groupId !== "string" || !sample.groupId.trim()) {
                throw new Error(`Sample ${index + 1} needs an anonymous groupId (participant code or session group) for leakage-safe splitting.`);
            }
            if (!Array.isArray(sample.frames)) {
                throw new Error(`Sample ${index + 1} is missing its pose frames.`);
            }
        }

        const groups = [...new Set(samples.map(({ groupId }) => groupId.trim()))];
        if (groups.length < 5) {
            throw new Error("At least five distinct person/session groupIds are required for a held-out group split.");
        }
        const seed = process.env.FORMFIT_EVAL_SEED || "formfit-temporal-rules-v1";
        const orderedGroups = groups.slice().sort((a, b) => {
            const aHash = crypto.createHash("sha256").update(`${seed}:${a}`).digest("hex");
            const bHash = crypto.createHash("sha256").update(`${seed}:${b}`).digest("hex");
            return aHash.localeCompare(bHash);
        });
        const testGroupCount = Math.max(1, Math.ceil(orderedGroups.length * 0.2));
        const testGroups = new Set(orderedGroups.slice(0, testGroupCount));
        const heldOut = samples.filter((sample) => testGroups.has(sample.groupId.trim()));
        const predictions = heldOut.map((sample) => {
            const result = classifyExerciseSequence(sample.frames);
            const predicted = result.status === "multiple-exercises-detected"
                ? "multiple" : result.predictedExercise || "unknown";
            return { actual: sample.label, predicted };
        });
        const metrics = calculateClassifierMetrics(predictions);
        console.log(JSON.stringify({
            classifier: "temporal-pose-rules-v1 (experimental; not trained)",
            totalSamples: samples.length,
            developmentGroups: groups.length - testGroups.size,
            heldOutGroups: testGroups.size,
            heldOutSamples: heldOut.length,
            seed,
            metrics,
            note: "These metrics describe only this supplied, labelled dataset. Do not generalize them beyond its people, views, and recording conditions."
        }, null, 2));
    } catch (error) {
        console.error(`Could not evaluate exercise samples: ${error.message}`);
        process.exitCode = 1;
    }
}
