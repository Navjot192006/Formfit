# Exercise recognition validation dataset

## Current validation state

The exercise recognizer is an experimental temporal pose-rule prototype. The repository contains synthetic unit-test sequences, but **no labelled real-video validation samples**. Synthetic test results are not real-world accuracy. No exercise has a validated accuracy, precision, recall, or F1 score yet.

## Repository dataset structure

Use `validation/exercise-recognition/manifest.template.json` as the empty manifest shape. Keep consented raw videos under `validation/exercise-recognition/videos/` for private local curation. That directory is ignored by Git; do not commit participant videos. A manifest sample may point to its video using a safe relative `videoFile`, but the evaluator uses the timestamped MediaPipe `frames` exported by FormFit.

For every sample record:

- `sampleId`: unique anonymous clip code.
- `label`: independently annotated exercise ID, `unknown`, or `multiple`.
- `groupId`: pseudonymous participant/session group, stable across clips from the same participant when possible.
- `source`, `cameraAngle`, and `conditions`: upload/camera, view, lighting, plus a short note about distance, framing, occlusion, clothing, or movement speed when relevant.
- `expected.repetitions` for the six repetition exercises, or `expected.holdSeconds` for plank. Counts and hold duration must be annotated independently of model output.
- `frames`: timestamped 33-landmark poses exported by the existing UI after a human confirms/corrects the exercise label. The export contains pose coordinates, not raw video.

Collect multiple people and sessions across camera views, distances, lighting, clothing, complete/incomplete reps, varied speeds, pauses, and landmark occlusions. Keep every clip from one participant in the same evaluation group. Use a preselected held-out participant set; do not tune thresholds against that set and then report it as held out.

Suggested private layout:

```text
validation/exercise-recognition/
  manifest.json                 # Curator-filled; do not commit private data
  videos/                       # Optional consented original clips; Git ignored
  README.md
```

No videos or example records are included in this repository. Do not invent placeholder samples or interpret the empty manifest's output as a score.

## Run evaluation

Copy the empty template to a private `manifest.json`, populate it with real labelled samples, then run:

```powershell
node tools/evaluate-exercise-classifier.mjs validation/exercise-recognition/manifest.json
```

The evaluator runs the current recognizer on stored pose frames and runs the exercise detector for the ground-truth exercise to measure repetition/hold error. It reports overall top-candidate accuracy, per-class precision/recall/F1, support, confusion matrix (including uncertain), incorrect/uncertain sample IDs, mean absolute repetition-count error, and plank hold-duration error. Missing or unusable classifier predictions are counted as uncertain. A candidate that requires human confirmation is listed as uncertain even though its candidate label is included in the confusion matrix.

The evaluation does not train or tune thresholds. Metrics describe only the supplied dataset, its people, views, annotation policy, and recording conditions. Small or imbalanced samples can produce unstable metrics. Treat these as dataset-specific measurements, not a general accuracy guarantee.

## Existing detector coverage

The existing automated tests use synthetic pose sequences for squat, bicep curl, push-up, lunge, deadlift, shoulder press, and plank. Those tests check implementation behavior, edge cases, and measurement calculations; they do not provide real-world validation data. Form scores remain null for exercises without implemented scoring. Do not convert landmark visibility into a form score or claim calibration without labelled validation.
