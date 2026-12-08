import { EXERCISES } from "../constants.js";

export const CLASSIFIER_EVALUATION_LABELS = [
    ...EXERCISES.map(({ id }) => id), "unknown", "multiple"
];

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
        return [label, {
            precision: predictedCount ? truePositive / predictedCount : null,
            recall: actualCount ? truePositive / actualCount : null,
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
