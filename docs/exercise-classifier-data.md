# Exercise recognition: data and evaluation

## Current implementation

FormFit uses the existing browser MediaPipe Pose Landmarker and its existing `poseHistory`. The new recognizer samples one shared pose sequence over time, normalizes movement relative to body scale, and compares joint-angle ranges, relative wrist height, side-to-side asymmetry, body alignment, movement direction changes, and angular speed with readable exercise-specific rules.

This is an **experimental rule-based prototype**, not a trained classifier. Its candidate thresholds are centralized in `EXERCISE_CLASSIFIER_RULES`, but have not been measured on a representative video dataset. It never presents a probability or accuracy percentage, and it always asks the user to confirm or correct an exercise candidate. Unclear, low-visibility, interrupted, unknown, or mixed clips remain unresolved and can use manual selection.

| Similar patterns | Evidence used by the prototype |
|---|---|
| Squat / deadlift | Relative hip and knee movement plus torso inclination; a hinge-dominant pattern is only a candidate |
| Lunge / squat | Side-to-side knee-angle asymmetry versus relatively similar knee movement |
| Curl / shoulder press | Elbow movement, shoulder movement, and whether wrists reach above the shoulders |
| Push-up / plank | Horizontal body alignment plus changing versus mostly steady elbow position |

These are 2D landmark estimates. Camera angle, occlusion, clothing, equipment, and individual movement can produce a wrong or unknown result. Confirmation chooses the existing exercise analyzer; it does not validate the suggestion.

## Collecting labelled samples

After confirming or correcting an analysis, **Export labelled pose sample** downloads a JSON file to the user's device. FormFit does not upload it. The JSON contains timestamped pose landmarks, the curator-selected label, optional view/lighting/quality notes, and an anonymous participant/session code. It does not contain the raw video, account name, or email. Pose coordinates can still be sensitive movement data: collect only with participant consent, use pseudonymous group codes, and store/export files securely.

Collect examples for all seven labels (`squat`, `bicep-curl`, `push-up`, `lunge`, `deadlift`, `shoulder-press`, `plank`) plus `unknown` and `multiple`. Include multiple people, sessions, body proportions, camera distances, front/side/three-quarter views as appropriate, lighting/backgrounds, speeds, complete and incomplete cycles, and tracking dropouts. The exporter downsamples to a maximum of 240 timestamped frames per clip.

For each recording, verify the exercise label independently of the prototype suggestion. Use one stable `groupId` for all clips from the same person when possible; otherwise use a session code. Never split neighboring frames or clips from the same person across development and held-out groups. Retain a separate held-out group set until the rules are frozen. Add a short manifest note describing camera view and annotation decisions before evaluation.

## Held-out evaluation

Place exported sample objects in a JSON array. Review labels and add an anonymous `groupId` to every sample. Then run:

```powershell
node tools/evaluate-exercise-classifier.mjs path\to\labelled-samples.json
```

The script deterministically holds out 20% of distinct person/session groups and reports accuracy, per-class precision/recall, support, and a confusion matrix. It requires at least five distinct groups. It evaluates the current fixed rules; it does not train or tune them. If thresholds are changed after inspecting held-out results, that set is no longer held out and a new test group set is needed. Report results only alongside dataset size, group count, class balance, views, and recording conditions. The repository currently contains no manually labelled real-video dataset, so no real-world accuracy, precision, recall, or calibrated confidence is claimed.
