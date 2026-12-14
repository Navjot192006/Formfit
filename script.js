// ============================================================
// FITNESS AI
// MAIN APPLICATION CONTROLLER
// ============================================================
//
// script.js is intentionally kept small.
//
// Responsibilities:
// 1. Connect HTML elements to shared state
// 2. Initialize MediaPipe
// 3. Handle video selection
// 4. Start / resume video processing
// 5. Route analysis to the selected exercise
// 6. Run exercise-specific detection
// 7. Run exercise-specific analysis when available
// 8. Print final results
//
// Computer-vision logic belongs to the other modules.
// ============================================================


// ============================================================
// CORE
// ============================================================

import {
    initializePoseLandmarker,
    disposePoseLandmarker
} from "./core/initializePoseLandmarker.js";

import {
    startVideoProcessingLoop,
    stopVideoProcessingLoop,
    resetPoseProcessingTimestamp
} from "./core/processVideo.js";

import {
    resetSmoothing
} from "./landmarks/smoothLandmarks.js";

import { createActionGate } from "./core/actionGate.js";


// ============================================================
// DETECTION
// ============================================================

import {
    detectSquatReps
} from "./detection/detectSquatReps.js";

import {
    detectBicepCurlReps
} from "./detection/detectBicepCurlReps.js";

import {
    checkSideViewQuality
} from "./detection/checkSideViewQuality.js";

import {
    checkBicepCurlViewQuality
} from "./detection/checkBicepCurlViewQuality.js";


// ============================================================
// ANALYSIS
// ============================================================

import {
    analyzeRep
} from "./analysis/analyzeRep.js";

import {
    analyzeBicepCurlRep
} from "./analysis/analyzeBicepCurlRep.js";

import { EXERCISES, EXERCISE_NAMES } from "./constants.js";
import { getExerciseWorkoutMeasurements } from "./exercise-metrics.js";
import { EXPANDED_EXERCISES, analyzeExpandedExercise } from "./detection/exercises/index.js";
import { buildLabeledPoseSample, classifyExerciseSequence } from "./detection/classifyExercise.js";


// ============================================================
// SHARED STATE
// ============================================================

import {
    getPoseHistory,
    getSelectedExercise,
    setSelectedExercise,

    setVideo,
    setCanvas,
    setCtx,

    setVideoFile,
    setVideoURL,
    setVideoDimensions,
    setVideoDuration,

    setIsProcessingVideo,
    setIsVideoAnalysisComplete,

    setAnalysisStatus,

    setSideViewQuality,

    setCompleteReps,
    setAnalyzedReps,

    getPoseLandmarkerReady,
    setLiveWorkoutStartedAt,
    setLastLiveTimestamp,

    resetAnalysisState
} from "./state.js";

import {
    createWorkout,
    buildWorkoutRecord,
    isLoggedIn
} from "./db.js";


// ============================================================
// DOM ELEMENTS
// ============================================================

const videoInput =
    document.getElementById("videoInput");

const video =
    document.getElementById("video");

const canvas =
    document.getElementById("canvas");

const uploadArea =
    document.getElementById("uploadArea");

const modeButtons =
    document.querySelectorAll("[data-input-mode-button]");

const startCameraButton =
    document.getElementById("startCameraBtn");

const startWorkoutButton =
    document.getElementById("startWorkoutBtn");

const stopWorkoutButton =
    document.getElementById("stopWorkoutBtn");

const stopCameraButton =
    document.getElementById("stopCameraBtn");

const cameraFacingSelect =
    document.getElementById("cameraFacingSelect");

const liveCameraError =
    document.getElementById("liveCameraError");

const cameraDiagnosticElements = {
    origin: document.getElementById("cameraDiagOrigin"),
    secure: document.getElementById("cameraDiagSecure"),
    api: document.getElementById("cameraDiagApi"),
    policy: document.getElementById("cameraDiagPolicy"),
    permission: document.getElementById("cameraDiagPermission"),
    count: document.getElementById("cameraDiagCount"),
    selected: document.getElementById("cameraDiagSelected"),
    stream: document.getElementById("cameraDiagStream"),
    playback: document.getElementById("cameraDiagPlayback"),
    dimensions: document.getElementById("cameraDiagDimensions"),
    model: document.getElementById("cameraDiagModel"),
    tracking: document.getElementById("cameraDiagTracking"),
    error: document.getElementById("cameraDiagError")
};

const liveRepCountElement =
    document.getElementById("liveRepCount");
const liveRepLabelElement = document.getElementById("liveRepLabel");
const liveBestHoldMetric = document.getElementById("liveBestHoldMetric");
const liveBestHoldElement = document.getElementById("liveBestHold");

const liveJointAngleElement =
    document.getElementById("liveJointAngle");

const liveAngleLabelElement =
    document.getElementById("liveAngleLabel");

const liveWorkoutTimerElement =
    document.getElementById("liveWorkoutTimer");

const liveTrackingStatusElement =
    document.getElementById("liveTrackingStatus");

const liveCoachingCueElement =
    document.getElementById("liveCoachingCue");

const liveExerciseNameElement =
    document.getElementById("liveExerciseName");

let liveCameraStream = null;
let cameraRequestId = 0;
let cameraStarting = false;
let cameraStartupStatus = "Not started";
let cameraPermissionState = "Checking";
let cameraPermissionRevision = 0;
let cameraDeviceCount = "Not checked";
let cameraLastError = null;
let liveWorkoutActive = false;
let liveWorkoutStartGeneration = 0;
const liveWorkoutStartGate = createActionGate({ lockAfterSuccess: true });
const workoutSaveGate = createActionGate({ lockAfterSuccess: true });
let liveWorkoutStartedAt = null;
let lastLiveWorkoutDuration = null;
let lastLiveDetectionFrame = 0;
let lastLiveRepCount = 0;
let lastPlankSummary = null;
let lastExpandedSummary = null;
let lastAnalysisDurationSeconds = null;
let automaticDetectionEnabled = true;
let manualExerciseExplicitlySelected = false;
let lastClassificationResult = null;
let lastClassificationMetadata = null;
let awaitingExerciseConfirmation = false;
let liveTimerInterval = null;
let liveDetectionInterval = null;

const analysisStatusElement =
    document.getElementById("analysisStatus");

function updateAnalysisStatusUI(status) {

    if (!analysisStatusElement) {
        return;
    }

    const statusMessages = {
        loading: "Initializing AI",
        idle: "Ready for analysis",
        processing: "Processing movement",
        analyzing: "Analyzing form",
        complete: "Analysis complete",
        error: "Analysis error"
    };

    analysisStatusElement.textContent =
        statusMessages[status] ??
        "Ready for analysis";
}

const analyzerWorkspace =
    document.getElementById("analyzerWorkspace");

const scoreRingElement =
    document.getElementById("scoreRing");

const scoreVerdictElement =
    document.getElementById("scoreVerdict");

const workspaceStateByStatus = {
    loading: "idle",
    idle: "idle",
    processing: "analyzing",
    analyzing: "analyzing",
    complete: "results",
    error: "error"
};

const WORKSPACE_COPY = {
    idle: {
        step: "02", label: "Video upload",
        title: "Show us your <em>movement.</em>",
        sub: "Record from a clear side view for the most reliable analysis."
    },
    analyzing: {
        step: "02", label: "Analysis",
        title: "Reading your <em>form…</em>",
        sub: "We're tracking every joint while your video plays."
    },
    results: {
        step: "03", label: "Your report",
        title: "Here's your <em>form report.</em>",
        sub: "Scores, a rep-by-rep breakdown and coaching notes from your set."
    },
    error: {
        step: "02", label: "Analysis",
        title: "Let's try <em>that again.</em>",
        sub: "We couldn't get a reliable read on this video."
    }
};

function applyWorkspaceCopy(state) {

    const isCameraIdle =
        state === "idle" && analyzerWorkspace?.dataset.inputMode === "camera";

    const copy = isCameraIdle
        ? {
            step: "02",
            label: "Live camera",
            title: "Move with <em>confidence.</em>",
            sub: "Use your camera for a private, real-time movement check."
        }
        : WORKSPACE_COPY[state] ?? WORKSPACE_COPY.idle;

    const step = document.getElementById("wsStep");
    const label = document.getElementById("wsEyebrow");
    const title = document.getElementById("wsTitle");
    const sub = document.getElementById("wsSub");

    if (step) step.textContent = copy.step;
    if (label) label.textContent = copy.label;
    if (title) title.innerHTML = copy.title;
    if (sub) sub.textContent = copy.sub;
}

function setWorkspaceState(next) {

    if (!analyzerWorkspace || analyzerWorkspace.dataset.state === next) {
        return;
    }

    analyzerWorkspace.dataset.state = next;

    if (next !== "results") {
        delete analyzerWorkspace.dataset.tier;
    }

    applyWorkspaceCopy(next);

    if (next === "results") {
        renderResults();
    }
}

function syncWorkspaceState(status) {

    if (!analyzerWorkspace) {
        return;
    }

    const current = analyzerWorkspace.dataset.state;
    const next = workspaceStateByStatus[status] ?? "idle";

    if (next === "error" && analyzerWorkspace.dataset.inputMode === "camera") {
        if (liveCameraError?.hidden) {
            showLiveCameraError("No reliable body pose was detected. Check your lighting and keep the required body joints in frame.");
        }
        return;
    }

    // Late AI initialization must not pull the user back to the upload view.
    if (next === "idle" && current !== "idle") return;

    // An error before any video exists should not hide the upload view.
    if (next === "error" && !video.getAttribute("src") && analyzerWorkspace?.dataset.inputMode !== "camera") return;

    // Replaying a finished video fires "processing" again: keep the results.
    // A new upload sets the state itself.
    if (next === "analyzing" && (current === "results" || current === "error")) return;

    setWorkspaceState(next);
}

function updateAnalysisStatus(status) {

    setAnalysisStatus(status);

    setAnalysisErrorGuidance();

    updateAnalysisStatusUI(status);

    syncWorkspaceState(status);
}

function setAnalysisErrorGuidance() {
    const checklist = document.getElementById("analysisErrorChecklist");
    if (!checklist) return;

    checklist.innerHTML = getSelectedExercise() === "bicep-curl"
        ? "<li>Keep one shoulder, elbow, and wrist clearly in frame</li><li>Use clear lighting and hold the camera steady</li><li>Choose a side or slightly angled view</li>"
        : "<li>Use a true side view</li><li>Keep your whole body in frame</li><li>Hold the phone steady</li>";
}

// ============================================================
// CANVAS / VIDEO ALIGNMENT
// ============================================================

function syncCanvasToVideo() {
    const videoStage =
        video.closest(".video-stage");

    if (!videoStage || !video.videoWidth || !video.videoHeight) {
        return;
    }

    const videoRect =
        video.getBoundingClientRect();

    const stageRect =
        videoStage.getBoundingClientRect();

    canvas.style.left =
        `${videoRect.left - stageRect.left}px`;

    canvas.style.top =
        `${videoRect.top - stageRect.top}px`;

    canvas.style.width =
        `${videoRect.width}px`;

    canvas.style.height =
        `${videoRect.height}px`;
}

window.addEventListener(
    "resize",
    syncCanvasToVideo
);

const exerciseCards =
    document.querySelectorAll(".exercise-card");
const exerciseGrid = document.getElementById("exerciseGrid");
const manualExerciseHeading = document.getElementById("manualExerciseHeading");
const startAiAnalysisButton = document.getElementById("startAiAnalysisBtn");
const chooseManualExerciseButton = document.getElementById("chooseManualExerciseBtn");
const useAutomaticDetectionButton = document.getElementById("useAutomaticDetectionBtn");

const selectedExerciseLabel =
    document.getElementById("selectedExerciseLabel");

const currentExerciseLabel =
    document.getElementById("currentExerciseLabel");

const repCountElement =
    document.getElementById("repCount");

const formScoreElement =
    document.getElementById("formScore");

const rangeOfMotionElement =
    document.getElementById("rangeOfMotion");

const tempoElement =
    document.getElementById("tempo");

const analysisFeedbackText =
    document.getElementById("analysisFeedbackText");

// ============================================================
// UPDATE ANALYZER METRICS
// ============================================================

let latestAnalyzedReps = [];

const SCORED_EXERCISE_METRICS = {
    squat: [
        { label: "Depth", key: "depthScore" },
        { label: "Hip position", key: "hipScore" },
        { label: "Torso control", key: "torsoScore" },
        { label: "Bottom stability", key: "bottomStabilityScore" }
    ],
    "bicep-curl": [
        { label: "Elbow stability", key: "elbowStability.score" },
        { label: "Torso control", key: "torso.score" },
        { label: "Range of motion", key: "totalRom.score" },
        { label: "Tempo", key: "tempo.score" }
    ]
};

function setExerciseResultPresentation(exercise) {
    const scoreScale = document.getElementById("formScoreScale");
    if (scoreScale) scoreScale.hidden = exercise === "deadlift";
}

function updateExerciseScoreStats(reps) {
    const scoreStats = document.getElementById("exerciseScoreStats");
    if (!scoreStats) return;

    const definitions = SCORED_EXERCISE_METRICS[getSelectedExercise()];
    if (!definitions || !reps.length) {
        scoreStats.replaceChildren();
        scoreStats.hidden = true;
        return;
    }

    scoreStats.innerHTML = definitions.map(({ label, key }) => {
        const average = averageOf(reps, key);
        const valueText = average === null ? "Not measured" : `${Math.round(average)}%`;
        const meterValue = average === null ? 0 : Math.max(0, Math.min(100, average));
        const tier = average === null ? "mid" : tierOf(average);
        return `<article class="rs-stat rs-score-stat" data-tier="${tier}">
            <div class="rs-stat-top"><span class="rs-score-mark" aria-hidden="true"></span><span class="ws-label">${label}</span></div>
            <strong class="${average === null ? "is-unavailable" : ""}">${valueText}</strong>
            <div class="rs-score-track" aria-hidden="true"><i style="width:${meterValue.toFixed(1)}%"></i></div>
            <small>Average across ${reps.length} ${reps.length === 1 ? "rep" : "reps"}</small>
        </article>`;
    }).join("");
    scoreStats.hidden = false;
}

function averageOf(reps, ...keys) {

    const values = [];

    reps.forEach((rep) => {
        for (const key of keys) {
            const raw = key.split(".").reduce((value, part) => value?.[part], rep);
            if (raw == null) continue;
            const value = Number(raw);
            if (Number.isFinite(value)) {
                values.push(value);
                return;
            }
        }
    });

    return values.length
        ? values.reduce((sum, v) => sum + v, 0) / values.length
        : null;
}

function updateAnalyzerMetrics(analyzedReps) {

    latestAnalyzedReps = Array.isArray(analyzedReps) ? analyzedReps : [];
    const reps = latestAnalyzedReps;
    const exercise = getSelectedExercise();
    setExerciseResultPresentation(exercise);
    updateExerciseScoreStats(reps);

    if (analysisFeedbackText) {
        analysisFeedbackText.innerHTML = "";
    }

    if (reps.length === 0) {
        setText(repCountElement, "0");
        setText(formScoreElement, "—");
        setText(rangeOfMotionElement, "—");
        setText(tempoElement, "—");
        const romLabel = document.getElementById("rangeOfMotionLabel");
        const tempoLabel = document.getElementById("tempoLabel");
        if (romLabel) romLabel.textContent = "Range of motion";
        if (tempoLabel) tempoLabel.textContent = "Tempo";
        const curlErrorElement = document.getElementById("analysisErrorMessage");
        if (curlErrorElement) {
            curlErrorElement.textContent =
                "This can happen when the angle, framing or lighting isn't ideal, or if something went wrong during analysis. Try again with:";
        }
        if (exercise === "deadlift") {
            setText(scoreVerdictElement, "Not scored");
            setText(scoreSummaryElement, "No calibrated Deadlift form score is available.");
        }
        return;
    }

    const score = averageOf(reps, "formScore");
    const rom = averageOf(reps, "rangeOfMotion", "rom");
    const tempo = averageOf(reps, "duration");

    setText(repCountElement, String(reps.length));
    setText(formScoreElement, score !== null ? score.toFixed(1) : "—");
    setText(rangeOfMotionElement, rom !== null ? `${rom.toFixed(1)}°` : "—");
    setText(tempoElement, tempo !== null ? `${tempo.toFixed(1)}s` : "—");
    if (exercise === "deadlift") {
        setText(scoreVerdictElement, "Not scored");
        setText(scoreSummaryElement, "No calibrated Deadlift form score is available. Landmark visibility is not form accuracy.");
    }
    const curlReport = exercise === "bicep-curl";
    const romLabel = document.getElementById("rangeOfMotionLabel");
    const tempoLabel = document.getElementById("tempoLabel");
    const exerciseLabels = {
        "push-up": ["Elbow angle range", "Average rep duration"],
        lunge: ["Front-knee angle range", "Average rep duration"],
        deadlift: ["Hip-angle range", "Average rep duration"],
        "shoulder-press": ["Elbow angle range", "Average rep duration"]
    }[exercise];
    if (romLabel) romLabel.textContent = exerciseLabels?.[0] || (curlReport ? "Elbow ROM" : "Range of motion");
    if (tempoLabel) tempoLabel.textContent = exerciseLabels?.[1] || (curlReport ? "Rep duration" : "Tempo");

    const feedback = [...new Set(
        reps
            .flatMap((rep) => Array.isArray(rep.feedback) ? rep.feedback : [])
            .filter((text) => typeof text === "string" && text.trim().length > 0)
    )];

    if (!analysisFeedbackText) {
        return;
    }

    if (feedback.length === 0) {
        const item = document.createElement("div");
        item.className = "analysis-feedback-item";
        item.textContent = "No specific form feedback available.";
        analysisFeedbackText.appendChild(item);
        return;
    }

    feedback.forEach((text) => {

        const isPositive = isPositiveFeedback(text);
        const isCorrection = isCorrectionFeedback(text);

        const item = document.createElement("div");

        item.className = isPositive ? "analysis-feedback-item is-positive"
            : isCorrection ? "analysis-feedback-item is-correction" : "analysis-feedback-item is-observation";

        item.textContent = text;

        analysisFeedbackText.appendChild(item);
    });
}


// ============================================================
// EXERCISE SELECTION
// ============================================================

function renderExerciseReadiness(config) {
    const panel = document.getElementById("exerciseReadiness");
    if (!panel || !config) return;
    panel.hidden = automaticDetectionEnabled;
    panel.replaceChildren();

    const heading = document.createElement("strong");
    heading.textContent = config.readiness === "beta"
        ? `${config.name} · BETA — real-video validation needed`
        : `${config.name} · existing analyzer`;
    panel.appendChild(heading);

    const checklist = document.createElement("ul");
    const items = config.readiness === "beta"
        ? [
            ["Exercise selection routes to its dedicated detector", true],
            ["Synthetic landmark tests cover complete and incomplete movement", true],
            ["Workout API and saved report fields are connected", true],
            ["Representative upload and live-camera clips compared with labels", false]
        ]
        : [
            ["Dedicated exercise analysis remains available", true],
            ["Real-video validation status is not assessed by this new-exercise checklist", false]
        ];
    for (const [label, complete] of items) {
        const item = document.createElement("li");
        item.className = complete ? "is-complete" : "is-pending";
        item.textContent = `${complete ? "✓" : "○"} ${label}`;
        checklist.appendChild(item);
    }
    panel.appendChild(checklist);
}

function setExerciseMode(mode) {
    automaticDetectionEnabled = mode === "automatic";
    if (analyzerWorkspace) analyzerWorkspace.dataset.exerciseMode = automaticDetectionEnabled ? "automatic" : "manual";
    if (exerciseGrid) exerciseGrid.hidden = automaticDetectionEnabled;
    if (manualExerciseHeading) manualExerciseHeading.hidden = automaticDetectionEnabled;
    if (startAiAnalysisButton) startAiAnalysisButton.closest(".automatic-analysis-start").hidden = !automaticDetectionEnabled;
    if (selectedExerciseLabel) {
        selectedExerciseLabel.textContent = automaticDetectionEnabled
            ? "AI detection selected"
            : `${EXERCISE_NAMES[getSelectedExercise()] || "Exercise"} selected`;
    }
    const config = EXERCISES.find((item) => item.id === getSelectedExercise());
    if (config) renderExerciseReadiness(config);
    if (automaticDetectionEnabled && liveExerciseNameElement) liveExerciseNameElement.textContent = "Auto-detect";
    else if (liveExerciseNameElement) liveExerciseNameElement.textContent = EXERCISE_NAMES[getSelectedExercise()] || "Workout";
    if (currentExerciseLabel) currentExerciseLabel.textContent = automaticDetectionEnabled
        ? "Auto-detect" : (EXERCISE_NAMES[getSelectedExercise()] || "Workout");
}

function updateExerciseSelectionUI(exercise) {
    exerciseCards.forEach((card) => {
        const selected = card.dataset.exercise === exercise;
        card.classList.toggle("is-selected", selected);
        card.setAttribute("aria-pressed", String(selected));
    });
    const exerciseName = EXERCISE_NAMES[exercise] || "Workout";
    if (selectedExerciseLabel) selectedExerciseLabel.textContent = `${exerciseName} selected`;
    setText(liveExerciseNameElement, exerciseName);
    const selectedConfig = EXERCISES.find((item) => item.id === exercise);
    renderExerciseReadiness(selectedConfig);
    const workspaceSubtitle = document.getElementById("wsSub");
    if (workspaceSubtitle && selectedConfig) {
        workspaceSubtitle.textContent = `${selectedConfig.cameraGuide} Upload a video or use Live Camera; cues are 2D estimates.`;
    }
    setText(liveAngleLabelElement, ({
        squat: "Knee angle", "bicep-curl": "Elbow angle", "push-up": "Elbow angle",
        lunge: "Knee angle", deadlift: "Hip angle", "shoulder-press": "Elbow angle", plank: "Body alignment"
    })[exercise] || "Movement");
    if (liveRepLabelElement) liveRepLabelElement.textContent = exercise === "plank" ? "Valid hold" : "Repetitions";
    if (liveBestHoldMetric) liveBestHoldMetric.hidden = exercise !== "plank";
    if (currentExerciseLabel) currentExerciseLabel.textContent = exerciseName;
    setExerciseResultPresentation(exercise);
    updateExerciseScoreStats([]);
}

exerciseCards.forEach((card) => {
    card.addEventListener("click", () => {
        const exercise = card.dataset.exercise;

        if (!exercise) {
            return;
        }

        if (liveWorkoutActive && exercise !== getSelectedExercise()) {
            if (liveCoachingCueElement) {
                liveCoachingCueElement.textContent = "Stop this workout before changing exercises.";
            }
            return;
        }

        const exerciseChanged = exercise !== getSelectedExercise();
        setExerciseMode("manual");
        manualExerciseExplicitlySelected = true;
        setSelectedExercise(exercise);

        if (exerciseChanged && video.getAttribute("src")) {
            video.pause();
            video.currentTime = 0;
            resetAnalysisState();
            resetSmoothing();
            resetResultsUI();
            latestRawReps = [];
            repRecords = [];
            setWorkspaceState("analyzing");
            updateAnalysisStatus("idle");
        }

        updateExerciseSelectionUI(exercise);

        console.log(
            "Exercise selected:",
            getSelectedExercise()
        );
    });
});

startAiAnalysisButton?.addEventListener("click", () => {
    setInputMode("upload");
    setExerciseMode("automatic");
    videoInput.click();
});

chooseManualExerciseButton?.addEventListener("click", () => {
    manualExerciseExplicitlySelected = false;
    setExerciseMode("manual");
    if (selectedExerciseLabel) selectedExerciseLabel.textContent = "Choose an exercise";
    exerciseGrid?.scrollIntoView({ behavior: "smooth", block: "start" });
});

useAutomaticDetectionButton?.addEventListener("click", () => {
    setExerciseMode("automatic");
});

setExerciseMode("automatic");

const revealItems = document.querySelectorAll(".exercise-card, .coming-soon-card");

const revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
        if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            revealObserver.unobserve(entry.target);
        }
    });
}, { threshold: 0.15 });

revealItems.forEach((el, i) => {
    el.style.setProperty("--delay", `${i * 80}ms`);
    el.classList.add("reveal");
    revealObserver.observe(el);
});

// ============================================================
// BASIC VALIDATION
// ============================================================

if (!videoInput) {

    throw new Error(
        "videoInput element was not found in index.html"
    );

}


if (!video) {

    throw new Error(
        "video element was not found in index.html"
    );

}


if (!canvas) {

    throw new Error(
        "canvas element was not found in index.html"
    );

}


// ============================================================
// CANVAS CONTEXT
// ============================================================

const ctx =
    canvas.getContext("2d");

if (!ctx) {

    throw new Error(
        "Could not create 2D canvas context."
    );

}


// ============================================================
// REGISTER DOM WITH SHARED STATE
// ============================================================
//
// IMPORTANT
// ------------------------------------------------------------
// processVideo.js does NOT create its own video/canvas.
// It gets them from state.js.
//
// Therefore this must happen before processing begins.
// ============================================================

setVideo(video);

setCanvas(canvas);

setCtx(ctx);


// ============================================================
// LOCAL VIDEO URL
// ============================================================

let currentVideoURL = null;
let videoLoadGeneration = 0;


// ============================================================
// APPLICATION INITIALIZATION
// ============================================================

async function initializeApplication() {

    try {

        console.log(
            "================================"
        );

        console.log(
            "INITIALIZING FITNESS AI"
        );

        console.log(
            "================================"
        );


        console.log(
            "Selected exercise:",
            getSelectedExercise()
        );


        updateAnalysisStatus(
            "loading"
        );


        await initializePoseLandmarker();


        updateAnalysisStatus(
            "idle"
        );


        console.log(
            "Application initialized."
        );

    }

    catch (error) {

        updateAnalysisStatus(
            "error"
        );


        console.error(
            "Application initialization failed:",
            error
        );

    }

}


// ============================================================
// VIDEO SELECTION
// ============================================================

videoInput.addEventListener(
    "change",
    async (event) => {

        const file =
            event.target.files?.[0];


        if (!file) {
            return;
        }

        const fileExtension = file.name.split(".").pop()?.toLowerCase();
        const supportedVideo = file.type.startsWith("video/") || ["mp4", "webm", "mov", "m4v"].includes(fileExtension);
        if (!supportedVideo || file.size <= 0 || file.size > 500 * 1024 * 1024) {
            videoInput.value = "";
            showDropError(!supportedVideo
                ? "Choose a supported video file (MP4, WebM, MOV, or M4V)."
                : file.size <= 0 ? "That video file is empty." : "This video is over the 500 MB browser-analysis limit.");
            return;
        }

        if (!automaticDetectionEnabled && !manualExerciseExplicitlySelected) {
            videoInput.value = "";
            showDropError("Choose an exercise manually first, or switch back to automatic detection.");
            return;
        }


        console.log(
            "================================"
        );

        console.log(
            "NEW VIDEO SELECTED"
        );

        console.log(
            "================================"
        );


        console.log(
            "Exercise:",
            automaticDetectionEnabled ? "automatic detection" : getSelectedExercise()
        );


        console.log(
            "File:",
            file.name
        );

        console.log(
            "Type:",
            file.type
        );

        console.log(
            "Size:",
            (file.size / 1024 / 1024).toFixed(2),
            "MB"
        );


        // ====================================================
        // STOP PREVIOUS PROCESSING
        // ====================================================

        const generation = ++videoLoadGeneration;
        stopVideoProcessingLoop();
        setIsProcessingVideo(
            false
        );


        video.pause();
        video.onloadedmetadata = null;
        ctx.clearRect(0, 0, canvas.width, canvas.height);


        // ====================================================
        // RESET PREVIOUS ANALYSIS
        // ====================================================

        resetAnalysisState();
        resetSmoothing();


        // ====================================================
        // RELEASE OLD OBJECT URL
        // ====================================================

        if (currentVideoURL) {

            URL.revokeObjectURL(
                currentVideoURL
            );

            currentVideoURL = null;

        }


        // ====================================================
        // STORE FILE
        // ====================================================

        setVideoFile(
            file
        );


        // ====================================================
        // CREATE NEW OBJECT URL
        // ====================================================

        currentVideoURL =
            URL.createObjectURL(
                file
            );


        setVideoURL(
            currentVideoURL
        );


        video.src = currentVideoURL;


        // ====================================================
        // VIDEO METADATA
        // ====================================================

        video.onloadedmetadata =
            async () => {

                const isCurrentVideo = () => generation === videoLoadGeneration && video.src === currentVideoURL;
                if (!isCurrentVideo()) return;

                if (!Number.isFinite(video.duration) || video.duration <= 0 || video.videoWidth < 64 || video.videoHeight < 64) {
                    clearVideo();
                    showDropError("This video could not be decoded or has no usable picture frames. Try a standard MP4 or WebM video.");
                    return;
                }

                console.log(
                    "================================"
                );

                console.log(
                    "VIDEO METADATA LOADED"
                );

                console.log(
                    "================================"
                );


                console.log(
                    "Resolution:",
                    video.videoWidth,
                    "x",
                    video.videoHeight
                );


                console.log(
                    "Duration:",
                    video.duration,
                    "seconds"
                );


                // ------------------------------------------------
                // STORE VIDEO INFORMATION
                // ------------------------------------------------

                setVideoDimensions(
                    video.videoWidth,
                    video.videoHeight
                );


                setVideoDuration(
                    video.duration
                );


                // ------------------------------------------------
                // MATCH CANVAS TO VIDEO
                // ------------------------------------------------

                canvas.width =
                    video.videoWidth;

                canvas.height =
                    video.videoHeight;

                syncCanvasToVideo();


                // ------------------------------------------------
                // CLEAR OLD SKELETON
                // ------------------------------------------------

                ctx.clearRect(
                    0,
                    0,
                    canvas.width,
                    canvas.height
                );


                // ------------------------------------------------
                // STATUS
                // ------------------------------------------------

                updateAnalysisStatus(
                    "processing"
                );

                // ------------------------------------------------
                // FRESH LANDMARKER FOR THIS VIDEO
                // ------------------------------------------------

                if (!(await prepareLandmarkerForNewVideo(isCurrentVideo)) || !isCurrentVideo()) {
                    return;
                }


                // ------------------------------------------------
                // START PLAYBACK
                // ------------------------------------------------

                try {

                    await video.play();


                    console.log(
                        "Video playback started."
                    );

                }

                catch (error) {

                    console.warn(
                        "Automatic playback failed."
                    );

                    console.warn(
                        "Press play manually."
                    );

                    console.error(
                        error
                    );

                }

            };

        video.load();

    }
);

// ============================================================
// DRAG AND DROP VIDEO UPLOAD
// ============================================================

if (uploadArea) {

    uploadArea.addEventListener(
        "dragover",
        (event) => {

            event.preventDefault();

            uploadArea.classList.add(
                "is-dragging"
            );

        }
    );


    uploadArea.addEventListener(
        "dragleave",
        () => {

            uploadArea.classList.remove(
                "is-dragging"
            );

        }
    );


    uploadArea.addEventListener(
        "drop",
        (event) => {

            event.preventDefault();

            uploadArea.classList.remove(
                "is-dragging"
            );


            const file =
                event.dataTransfer.files?.[0];


            if (!file) {
                return;
            }


            if (!file.type.startsWith("video/")) {

                console.warn(
                    "Dropped file is not a video."
                );

                return;

            }


            const dataTransfer =
                new DataTransfer();

            dataTransfer.items.add(file);

            videoInput.files =
                dataTransfer.files;


            videoInput.dispatchEvent(
                new Event(
                    "change",
                    {
                        bubbles: true
                    }
                )
            );

        }
    );

}


// ============================================================
// VIDEO PLAY
// ============================================================
//
// If the video is resumed after a pause,
// processing resumes as well.
// ============================================================

video.addEventListener(
    "play",
    () => {

        if (analyzerWorkspace?.dataset.inputMode === "camera") {
            // Camera preview is allowed before the user explicitly starts a workout.
            // The live analysis loop starts only from the Start Workout button.
            return;
        }

        if (video.ended) {
            return;
        }


        const workspaceState = analyzerWorkspace?.dataset.state;

        if (workspaceState === "results" || workspaceState === "error") {
            return;
        }


        console.log(
            "Starting / resuming pose analysis..."
        );


        setIsProcessingVideo(
            true
        );


        updateAnalysisStatus(
            "processing"
        );


        startVideoProcessingLoop();

    }
);


// ============================================================
// VIDEO PAUSE
// ============================================================
//
// IMPORTANT:
// We DO NOT reset poseHistory here.
//
// Pausing a video must not destroy accumulated
// analysis data.
// ============================================================

video.addEventListener(
    "pause",
    () => {

        setIsProcessingVideo(
            false
        );


        // Do not reset analysis state.

    }
);


// ============================================================
// VIDEO ENDED
// ============================================================

function renderExpandedSummary(exercise, details) {
    const element = document.getElementById("exerciseSummary");
    if (!element) return;
    const measurements = getExerciseWorkoutMeasurements(exercise, details);
    element.hidden = !measurements.length;
    if (!measurements.length) { element.innerHTML = ""; return; }
    const name = EXERCISE_NAMES[exercise] || "Exercise";
    element.innerHTML = `<span class="ws-label">SESSION MEASUREMENTS</span><h4>${esc(name)} summary</h4>
        <ul class="exercise-summary-grid">${measurements.map(({ label, display }) =>
        `<li><span>${esc(label)}</span><strong>${esc(display)}</strong></li>`
    ).join("")}</ul>
        <small>Measurements come from visible 2D pose landmarks. No calibrated form score is generated.</small>`;
}

function finishExpandedExerciseAnalysis(exercise, frames) {
    const name = EXERCISE_NAMES[exercise] || "Exercise";
    lastAnalysisDurationSeconds = analyzerWorkspace?.dataset.inputMode === "camera"
        ? lastLiveWorkoutDuration
        : (Number.isFinite(video.duration) ? video.duration : (frames.at(-1)?.time ?? null));
    const sessionDuration = Number.isFinite(lastAnalysisDurationSeconds) ? lastAnalysisDurationSeconds : 0;
    const result = analyzeExpandedExercise(exercise, frames, { sessionDuration, finalized: true });
    lastExpandedSummary = result.summary;
    latestRawReps = result.reps;
    setCompleteReps(result.reps);

    if (result.mode === "hold") {
        lastPlankSummary = result.summary;
        latestRawReps = [];
        setCompleteReps([]);
        setAnalyzedReps([]);
        latestAnalyzedReps = [];
        setExerciseResultPresentation(exercise);
        updateExerciseScoreStats([]);
        setText(repCountElement, formatDuration(result.summary.validSeconds));
        setText(formScoreElement, "—");
        setText(rangeOfMotionElement, formatDuration(result.summary.bestSeconds));
        setText(tempoElement, formatDuration(result.summary.sessionSeconds));
        const countLabel = document.getElementById("repCountLabel");
        const rangeLabel = document.getElementById("rangeOfMotionLabel");
        const tempoLabel = document.getElementById("tempoLabel");
        if (countLabel) countLabel.textContent = "Valid hold";
        if (rangeLabel) rangeLabel.textContent = "Best hold";
        if (tempoLabel) tempoLabel.textContent = "Session time";
        setText(scoreVerdictElement, result.summary.validSeconds > 0 ? "Hold completed" : "No valid hold");
        setText(scoreSummaryElement, `${result.summary.status.replaceAll("-", " ")}; ${result.summary.trackingInterruptions} tracking interruptions; ${result.summary.alignmentObservations} alignment observations.`);

        const summaryElement = document.getElementById("plankSummary");
        const exerciseSummary = document.getElementById("exerciseSummary");
        if (exerciseSummary) { exerciseSummary.hidden = true; exerciseSummary.innerHTML = ""; }
        if (summaryElement) {
            summaryElement.hidden = false;
            summaryElement.innerHTML = `<span class="ws-label">PLANK SESSION</span><h4>${esc(name)} hold summary</h4>
                <dl><div><dt>Valid hold time</dt><dd>${esc(formatDuration(result.summary.validSeconds))}</dd></div>
                <div><dt>Best uninterrupted hold</dt><dd>${esc(formatDuration(result.summary.bestSeconds))}</dd></div>
                <div><dt>Current state</dt><dd>${esc(result.summary.status.replaceAll("-", " "))}</dd></div>
                <div><dt>Session duration</dt><dd>${esc(formatDuration(result.summary.sessionSeconds))}</dd></div>
                <div><dt>Tracking interruptions</dt><dd>${result.summary.trackingInterruptions}</dd></div>
                <div><dt>Alignment observations</dt><dd>${result.summary.alignedObservations} / ${result.summary.alignmentObservations}</dd></div>
                <div><dt>Mean / maximum body-line deviation</dt><dd>${Number.isFinite(result.summary.meanBodyLineDeviation) ? result.summary.meanBodyLineDeviation.toFixed(3) : "Not measured"} / ${Number.isFinite(result.summary.maxBodyLineDeviation) ? result.summary.maxBodyLineDeviation.toFixed(3) : "Not measured"}</dd></div>
                <div><dt>Estimated alignment</dt><dd>${result.summary.assessment?.observed ? (result.summary.assessment.aligned ? "Aligned at last observation" : "Position adjustment at last observation") : "Not measured"}</dd></div></dl>
                <p>${result.summary.feedback.map((message) => esc(message)).join(" ")}</p>
                <small>2D pose estimate for exercise coaching; not a medical or safety assessment. No repetition count is used.</small>`;
        }
        const repSection = document.querySelector(".rs-reps");
        if (repSection) repSection.hidden = true;
        if (analysisFeedbackText) {
            analysisFeedbackText.innerHTML = "";
            result.summary.feedback.forEach((message) => {
                const item = document.createElement("div");
                item.className = "analysis-feedback-item";
                item.textContent = message;
                analysisFeedbackText.appendChild(item);
            });
        }
    } else {
        lastPlankSummary = null;
        const plankElement = document.getElementById("plankSummary");
        if (plankElement) { plankElement.hidden = true; plankElement.innerHTML = ""; }
        setAnalyzedReps(result.reps);
        updateAnalyzerMetrics(result.reps);
        const countLabel = document.getElementById("repCountLabel");
        const rangeLabel = document.getElementById("rangeOfMotionLabel");
        const tempoLabel = document.getElementById("tempoLabel");
        if (countLabel) countLabel.textContent = "Reps";
        if (rangeLabel) rangeLabel.textContent = "Average movement range";
        if (tempoLabel) tempoLabel.textContent = "Average rep duration";
        const repSection = document.querySelector(".rs-reps");
        if (repSection) repSection.hidden = false;
        renderExpandedSummary(exercise, result.summary.details);
    }

    setText(liveExerciseNameElement, name);
    setIsVideoAnalysisComplete(true);
    setIsProcessingVideo(false);
    updateAnalysisStatus("complete");
}

function renderExerciseRecognition(result) {
    const panel = document.getElementById("exerciseRecognitionPanel");
    const title = document.getElementById("exerciseRecognitionTitle");
    const message = document.getElementById("exerciseRecognitionMessage");
    const list = document.getElementById("exerciseRecognitionCandidates");
    const confirm = document.getElementById("confirmDetectedExerciseBtn");
    const correction = document.getElementById("correctExerciseSelect");
    if (!panel || !title || !message || !list || !confirm) return;

    const statusTitle = {
        "candidate-needs-confirmation": `Possible match: ${EXERCISE_NAMES[result.predictedExercise] || "Exercise"}`,
        ambiguous: "More than one movement pattern fits",
        "multiple-exercises-detected": "This clip may contain multiple exercises",
        "insufficient-body-visibility": "The body was not visible clearly enough",
        "poor-quality-video": "Pose tracking was interrupted too often",
        "insufficient-input": "More movement is needed",
        "unknown-exercise": "No supported exercise was clear enough"
    };
    title.textContent = statusTitle[result.status] || "Review the exercise choice";
    message.textContent = `${result.reason} ${result.validFrames} of ${result.sampledFrames} sampled frames contained a usable pose.`;
    list.replaceChildren();
    for (const candidate of result.candidates || []) {
        const item = document.createElement("li");
        const name = document.createElement("strong");
        name.textContent = EXERCISE_NAMES[candidate.exercise] || candidate.exercise;
        const evidence = document.createElement("span");
        evidence.textContent = (candidate.evidence || []).join(" · ");
        item.append(name, evidence);
        list.appendChild(item);
    }
    confirm.hidden = result.status !== "candidate-needs-confirmation";
    confirm.textContent = result.predictedExercise
        ? `Confirm ${EXERCISE_NAMES[result.predictedExercise]} and analyze`
        : "Confirm suggestion";
    if (correction) correction.value = "";
    panel.hidden = false;
    panel.scrollIntoView({ behavior: "smooth", block: "center" });
}

function renderClassificationReport() {
    const report = document.getElementById("classificationReport");
    const exportButton = document.getElementById("exportLabeledPoseBtn");
    if (!report || !lastClassificationMetadata) {
        if (report) report.hidden = true;
        if (exportButton) exportButton.hidden = true;
        return;
    }
    const name = EXERCISE_NAMES[lastClassificationMetadata.confirmedExercise] || "Exercise";
    report.replaceChildren();
    const label = document.createElement("span");
    label.className = "ws-label";
    label.textContent = "EXERCISE RECOGNITION";
    const heading = document.createElement("h4");
    const manualOnly = lastClassificationMetadata.method === "manual-selection";
    heading.textContent = manualOnly
        ? `Manually selected: ${name}`
        : lastClassificationMetadata.manuallyCorrected
            ? `You corrected the suggestion to ${name}`
            : lastClassificationMetadata.predictedExercise
                ? `You confirmed ${name}`
                : `You selected ${name} after an unclear result`;
    const note = document.createElement("p");
    const hadSuggestion = Boolean(lastClassificationMetadata.predictedExercise);
    note.textContent = manualOnly
        ? "Manual exercise selection was used; the automatic recognizer did not choose this analyzer."
        : hadSuggestion
            ? "Experimental temporal pose rules produced a possible match. Recognition is not trained or calibrated; your confirmation selected this analyzer."
            : "Automatic recognition did not produce a clear exercise candidate. You selected this analyzer manually; no confidence score is available.";
    report.append(label, heading, note);
    if (lastClassificationResult) {
        const exportTitle = document.createElement("p");
        exportTitle.className = "pose-export-title";
        exportTitle.textContent = "Optional data collection · downloads pose points only, never the video.";
        report.appendChild(exportTitle);
        const options = document.createElement("div");
        options.className = "pose-export-options";
        const field = (caption, id, control) => {
            const wrapper = document.createElement("label");
            wrapper.htmlFor = id;
            wrapper.append(document.createTextNode(caption), control);
            control.id = id;
            control.name = id;
            return wrapper;
        };
        const textInput = document.createElement("input");
        textInput.type = "text";
        textInput.maxLength = 80;
        textInput.placeholder = "e.g. participant-04";
        textInput.autocomplete = "off";
        options.appendChild(field("Anonymous participant/session code", "poseDatasetGroupId", textInput));

        const createSelect = (values, selected) => {
            const select = document.createElement("select");
            for (const [value, text] of values) {
                const option = document.createElement("option");
                option.value = value;
                option.textContent = text;
                select.appendChild(option);
            }
            select.value = selected;
            return select;
        };
        options.appendChild(field("Verified dataset label", "poseDatasetLabel", createSelect([
            ...EXERCISES.map(({ id, name }) => [id, name]), ["unknown", "Unknown / other"], ["multiple", "Multiple exercises"]
        ], lastClassificationMetadata.confirmedExercise)));
        options.appendChild(field("Camera view", "poseDatasetView", createSelect([
            ["unknown", "View not recorded"], ["side", "Side"], ["front", "Front"], ["three-quarter", "Three-quarter"]
        ], "unknown")));
        options.appendChild(field("Lighting", "poseDatasetLighting", createSelect([
            ["unknown", "Lighting not recorded"], ["bright", "Bright"], ["normal", "Normal"], ["dim", "Dim"]
        ], "unknown")));
        options.appendChild(field("Movement quality", "poseDatasetQuality", createSelect([
            ["unknown", "Quality not recorded"], ["complete", "Complete cycle / hold"], ["incomplete", "Incomplete cycle"], ["occluded", "Partly occluded"]
        ], "unknown")));
        report.appendChild(options);
        const privacy = document.createElement("p");
        privacy.className = "pose-export-privacy";
        privacy.textContent = "Pose coordinates can still be sensitive movement data. Export only with participant consent and use anonymous group codes; the file is not uploaded by FormFit.";
        report.appendChild(privacy);
    }
    report.hidden = false;
    if (exportButton) exportButton.hidden = !lastClassificationResult;
}

function confirmExerciseChoice(exercise) {
    if (!awaitingExerciseConfirmation || !lastClassificationResult || !EXERCISES.some((item) => item.id === exercise)) return;
    const predictedExercise = lastClassificationResult?.predictedExercise || null;
    lastClassificationMetadata = {
        status: lastClassificationResult?.status || "manual-selection",
        method: lastClassificationResult?.method || "manual-selection",
        predictedExercise,
        confirmedExercise: exercise,
        confidence: null,
        calibrated: false,
        manuallyCorrected: Boolean(predictedExercise && predictedExercise !== exercise)
    };
    setSelectedExercise(exercise);
    updateExerciseSelectionUI(exercise);
    manualExerciseExplicitlySelected = true;
    awaitingExerciseConfirmation = false;
    const panel = document.getElementById("exerciseRecognitionPanel");
    if (panel) panel.hidden = true;
    setText(analysisStatusElement, "Analyzing your confirmed exercise");
    finishCurrentAnalysis();
}

document.getElementById("confirmDetectedExerciseBtn")?.addEventListener("click", () => {
    if (lastClassificationResult?.predictedExercise) {
        confirmExerciseChoice(lastClassificationResult.predictedExercise);
    }
});

document.getElementById("analyzeCorrectedExerciseBtn")?.addEventListener("click", () => {
    const exercise = document.getElementById("correctExerciseSelect")?.value;
    if (!exercise) {
        const message = document.getElementById("exerciseRecognitionMessage");
        if (message) message.textContent = "Choose one of the seven exercises above to continue.";
        return;
    }
    confirmExerciseChoice(exercise);
});

document.getElementById("exportLabeledPoseBtn")?.addEventListener("click", () => {
    if (!lastClassificationMetadata?.confirmedExercise) return;
    try {
        const sample = buildLabeledPoseSample(getPoseHistory(), document.getElementById("poseDatasetLabel")?.value || lastClassificationMetadata.confirmedExercise, {
            source: analyzerWorkspace?.dataset.inputMode === "camera" ? "camera" : "upload",
            groupId: document.getElementById("poseDatasetGroupId")?.value || "",
            view: document.getElementById("poseDatasetView")?.value || "unknown",
            lighting: document.getElementById("poseDatasetLighting")?.value || "unknown",
            cycleQuality: document.getElementById("poseDatasetQuality")?.value || "unknown",
            recordingId: globalThis.crypto?.randomUUID?.() || `sample-${Date.now()}`
        });
        const blob = new Blob([JSON.stringify(sample, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `formfit-pose-sample-${sample.label}-${sample.recordingId}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    } catch (error) {
        console.error("Could not export pose sample:", error);
        setText(document.getElementById("saveStatus"), error.message || "Pose sample could not be exported.");
    }
});

function finishCurrentAnalysis() {

        setIsProcessingVideo(
            false
        );

        const workspaceState = analyzerWorkspace?.dataset.state;

        if (workspaceState === "results" || workspaceState === "error") {
            return;
        }


        console.log(
            "================================"
        );

        console.log(
            "VIDEO ANALYSIS FINISHED"
        );

        console.log(
            "================================"
        );


        console.log(
            "Exercise:",
            automaticDetectionEnabled ? "automatic detection" : getSelectedExercise()
        );


        // ====================================================
        // GET FRAME DATA
        // ====================================================
        //
        // poseHistory is the canonical frame-data store.
        //
        // It contains the processed MediaPipe pose frames
        // that were collected during video playback.
        // ====================================================

        const poseHistory =
            getPoseHistory();


        console.log(
            "Processed pose frames:",
            poseHistory.length
        );

        if (automaticDetectionEnabled && !lastClassificationMetadata) {
            lastClassificationResult = classifyExerciseSequence(poseHistory);
            awaitingExerciseConfirmation = true;
            renderExerciseRecognition(lastClassificationResult);
            setText(analysisStatusElement, "Review or correct the exercise suggestion");
            return;
        }


        // ====================================================
        // NO FRAME DATA
        // ====================================================

        if (
            poseHistory.length === 0
        ) {

            console.warn(
                "No pose frames were collected."
            );

            if (analyzerWorkspace?.dataset.inputMode === "camera") {
                showLiveCameraError(
                    getSelectedExercise() === "bicep-curl"
                        ? "No arm pose was tracked. Keep your shoulder, elbow and wrist visible, then try again."
                        : "No body pose was tracked. Keep your full body visible, then try again."
                );
            } else if (getSelectedExercise() === "bicep-curl") {
                const curlErrorElement =
                    document.getElementById("analysisErrorMessage");
                if (curlErrorElement) {
                    curlErrorElement.textContent =
                        "No arm pose could be tracked. Keep your shoulder, elbow, and wrist visible in a well-lit video, then try again.";
                }
            }

            updateAnalysisStatus(
                "error"
            );


            return;

        }

        if (!lastClassificationMetadata) {
            lastClassificationMetadata = {
                status: "manual-selection",
                method: "manual-selection",
                predictedExercise: null,
                confirmedExercise: getSelectedExercise(),
                confidence: null,
                calibrated: false,
                manuallyCorrected: false
            };
        }

        const expandedExercise = getSelectedExercise();
        if (EXPANDED_EXERCISES[expandedExercise]) {
            try {
                finishExpandedExerciseAnalysis(expandedExercise, poseHistory);
            } catch (error) {
                console.error("Expanded exercise analysis failed:", error);
                updateAnalysisStatus("error");
            }
            return;
        }


        // ====================================================
        // EXERCISE ROUTING
        // ====================================================
        //
        // IMPORTANT
        // ----------------------------------------------------
        // Squat and bicep curl have different:
        //
        // - side-view requirements
        // - movement signals
        // - repetition logic
        // - form metrics
        //
        // Therefore we must NOT run the squat pipeline
        // on a bicep curl video.
        // ====================================================


        // ====================================================
        // SQUAT PIPELINE
        // ====================================================

        if (
            getSelectedExercise() === "squat"
        ) {

            console.log(
                "================================"
            );

            console.log(
                "RUNNING SQUAT PIPELINE"
            );

            console.log(
                "================================"
            );


            // ==================================================
            // SQUAT SIDE VIEW QUALITY
            // ==================================================

            let sideViewResult = null;


            try {

                sideViewResult =
                    checkSideViewQuality(
                        poseHistory
                    );

            }

            catch (error) {

                console.error(
                    "Side-view quality check failed:",
                    error
                );

                if (analyzerWorkspace?.dataset.inputMode === "camera") {
                    showLiveCameraError("We couldn't assess this camera view. Position the camera steadily at your side and retry.");
                }


                updateAnalysisStatus(
                    "error"
                );


                return;

            }


            // ==================================================
            // STORE / PRINT SIDE VIEW QUALITY
            // ==================================================

            if (
                sideViewResult &&
                Number.isFinite(
                    sideViewResult.score
                )
            ) {

                setSideViewQuality(
                    sideViewResult.score
                );


                console.log(
                    "Side-view quality:",
                    sideViewResult.score.toFixed(3)
                );

            }


            // ==================================================
            // SQUAT SIDE VIEW VALIDATION
            // ==================================================

            if (
                sideViewResult &&
                sideViewResult.valid === false
            ) {

                console.warn(
                    "================================"
                );

                console.warn(
                    "SIDE VIEW REJECTED"
                );

                console.warn(
                    "================================"
                );


                console.warn(
                    "Please upload a proper side-view squat video."
                );

                if (analyzerWorkspace?.dataset.inputMode === "camera") {
                    showLiveCameraError("For squat feedback, place the camera at your side so your hips, knees and ankles are visible.");
                }


                updateAnalysisStatus(
                    "error"
                );


                return;

            }


            // ==================================================
            // DETECT SQUAT REPS
            // ==================================================

            let reps = [];


            try {

                reps =
                    detectSquatReps(
                        poseHistory
                    );

            }

            catch (error) {

                console.error(
                    "Squat detection failed:",
                    error
                );


                updateAnalysisStatus(
                    "error"
                );


                return;

            }


            // ==================================================
            // VALIDATE REP RESULT
            // ==================================================

            if (
                !Array.isArray(reps)
            ) {

                console.error(
                    "detectSquatReps() did not return an array."
                );


                updateAnalysisStatus(
                    "error"
                );


                return;

            }


            // ==================================================
            // STORE DETECTED REPS
            // ==================================================

            setCompleteReps(
                reps
            );

            latestRawReps = reps;


            console.log(
                "Total squat reps detected:",
                reps.length
            );


            // ==================================================
            // ANALYZE EVERY SQUAT REP
            // ==================================================

            updateAnalysisStatus(
                "analyzing"
            );


            const analyzedReps =
                reps
                    .map(
                        (rep) => {

                            try {

                                return analyzeRep(
                                    rep,
                                    poseHistory
                                );

                            }

                            catch (error) {

                                console.error(
                                    `Failed to analyze squat rep ${rep?.repNumber ??
                                    "unknown"
                                    }:`,
                                    error
                                );


                                return null;

                            }

                        }
                    )
                    .filter(
                        Boolean
                    );


            // ==================================================
            // STORE ANALYZED REPS
            // ==================================================

            setAnalyzedReps(
                analyzedReps
            );

            updateAnalyzerMetrics(analyzedReps);


            // ==================================================
            // DETAILED SQUAT REP ANALYSIS
            // ==================================================

            console.log(
                "================================"
            );

            console.log(
                "DETAILED SQUAT REP ANALYSIS"
            );

            console.log(
                "================================"
            );


            analyzedReps.forEach(
                (rep) => {

                    console.log(
                        `REP ${rep.repNumber}`
                    );


                    console.log(
                        "------------------------------"
                    );


                    console.log(
                        "Duration:",
                        Number.isFinite(
                            rep.duration
                        )
                            ? rep.duration.toFixed(2) +
                            " seconds"
                            : "Unavailable"
                    );


                    console.log(
                        "Primary side:",
                        rep.primarySide ??
                        "Unavailable"
                    );


                    console.log(
                        "Primary knee angle:",
                        Number.isFinite(
                            rep.primaryKneeAngle
                        )
                            ? rep.primaryKneeAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Primary hip angle:",
                        Number.isFinite(
                            rep.primaryHipAngle
                        )
                            ? rep.primaryHipAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Hip asymmetry:",
                        Number.isFinite(
                            rep.hipDifference
                        )
                            ? rep.hipDifference.toFixed(1) +
                            "°"
                            : "Not reliable"
                    );


                    console.log(
                        "Torso angle:",
                        Number.isFinite(
                            rep.torsoAngle
                        )
                            ? rep.torsoAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Depth ratio:",
                        Number.isFinite(
                            rep.depthRatio
                        )
                            ? rep.depthRatio.toFixed(3)
                            : "Unavailable"
                    );


                    console.log(
                        "Depth score:",
                        Number.isFinite(
                            rep.depthScore
                        )
                            ? rep.depthScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Knee score:",
                        Number.isFinite(
                            rep.kneeScore
                        )
                            ? rep.kneeScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Hip score:",
                        Number.isFinite(
                            rep.hipScore
                        )
                            ? rep.hipScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Torso score:",
                        Number.isFinite(
                            rep.torsoScore
                        )
                            ? rep.torsoScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Bottom stability:",
                        Number.isFinite(
                            rep.bottomStabilityScore
                        )
                            ? rep.bottomStabilityScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Form score:",
                        Number.isFinite(
                            rep.formScore
                        )
                            ? rep.formScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Feedback:",
                        Array.isArray(
                            rep.feedback
                        )
                            ? rep.feedback.join(
                                " | "
                            )
                            : "Unavailable"
                    );


                    // ------------------------------------------
                    // CONFIDENCE
                    // ------------------------------------------

                    if (
                        rep.confidence
                    ) {

                        console.log(
                            "Overall confidence:",
                            Number.isFinite(
                                rep.confidence.overall
                            )
                                ? (
                                    rep.confidence.overall *
                                    100
                                ).toFixed(1) + "%"
                                : "Unavailable"
                        );


                        console.log(
                            "Left side confidence:",
                            Number.isFinite(
                                rep.confidence.leftSide
                            )
                                ? (
                                    rep.confidence.leftSide *
                                    100
                                ).toFixed(1) + "%"
                                : "Unavailable"
                        );


                        console.log(
                            "Right side confidence:",
                            Number.isFinite(
                                rep.confidence.rightSide
                            )
                                ? (
                                    rep.confidence.rightSide *
                                    100
                                ).toFixed(1) + "%"
                                : "Unavailable"
                        );

                    }


                    console.log("");

                }
            );


            // ==================================================
            // FINAL SQUAT REP RESULTS
            // ==================================================

            console.log(
                "================================"
            );

            console.log(
                "SQUAT REP RESULTS"
            );

            console.log(
                "================================"
            );


            console.log(
                "Total reps detected:",
                reps.length
            );


            reps.forEach(
                (rep) => {

                    console.log(
                        `REP ${rep.repNumber}`
                    );


                    console.log(
                        "Start:",
                        Number.isFinite(
                            rep.startTime
                        )
                            ? rep.startTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Bottom:",
                        Number.isFinite(
                            rep.bottomTime
                        )
                            ? rep.bottomTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "End:",
                        Number.isFinite(
                            rep.endTime
                        )
                            ? rep.endTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Duration:",
                        Number.isFinite(
                            rep.duration
                        )
                            ? rep.duration.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Hip displacement:",
                        Number.isFinite(
                            rep.depth
                        )
                            ? rep.depth.toFixed(3)
                            : "Unavailable"
                    );


                    console.log(
                        "Minimum knee angle:",
                        Number.isFinite(
                            rep.bottomKneeAngle
                        )
                            ? rep.bottomKneeAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Bottom frame:",
                        Number.isInteger(
                            rep.bottomFrame
                        )
                            ? rep.bottomFrame
                            : "Unavailable"
                    );


                    console.log("");

                }
            );


            // ==================================================
            // COMPLETE DATA
            // ==================================================

            console.log(
                "Complete reps:",
                reps
            );


            console.log(
                "Analyzed reps:",
                analyzedReps
            );


            // ==================================================
            // MARK SQUAT ANALYSIS COMPLETE
            // ==================================================

            setIsVideoAnalysisComplete(
                true
            );


            setIsProcessingVideo(
                false
            );


            updateAnalysisStatus(
                "complete"
            );


            console.log(
                "================================"
            );

            console.log(
                "SQUAT ANALYSIS COMPLETE"
            );

            console.log(
                "================================"
            );


            return;

        }


        // ====================================================
        // BICEP CURL PIPELINE
        // ====================================================

        if (
            getSelectedExercise() === "bicep-curl"
        ) {

            console.log(
                "================================"
            );

            console.log(
                "RUNNING BICEP CURL PIPELINE"
            );

            console.log(
                "================================"
            );


            console.log(
                "Pose history frames:",
                poseHistory.length
            );


            const curlView = checkBicepCurlViewQuality(poseHistory);
            const curlErrorElement =
                document.getElementById("analysisErrorMessage");

            if (curlErrorElement) {
                curlErrorElement.textContent = curlView.message ??
                    "We couldn't read this video. Keep one arm clearly visible and try again.";
            }

            if (!curlView.valid) {
                console.warn("Bicep curl view rejected:", curlView.message);
                if (analyzerWorkspace?.dataset.inputMode === "camera") {
                    showLiveCameraError(curlView.message || "Keep your shoulder, elbow and wrist visible, then try again.");
                }
                updateAnalysisStatus("error");
                return;
            }


            // ==================================================
            // DETECT BICEP CURL REPS
            // ==================================================

            let reps = [];


            try {

                console.log(
                    "Starting bicep curl rep detection..."
                );


                reps =
                    detectBicepCurlReps(poseHistory, curlView.side);


            }

            catch (error) {

                console.error(
                    "Bicep curl detection failed:",
                    error
                );


                updateAnalysisStatus(
                    "error"
                );


                return;

            }


            // ==================================================
            // VALIDATE REP RESULT
            // ==================================================

            if (
                !Array.isArray(reps)
            ) {

                console.error(
                    "detectBicepCurlReps() did not return an array."
                );


                updateAnalysisStatus(
                    "error"
                );


                return;

            }


            // ==================================================
            // STORE DETECTED REPS
            // ==================================================

            setCompleteReps(
                reps
            );

            latestRawReps = reps;


            // ==================================================
            // ANALYZE EVERY BICEP CURL REP
            // ==================================================

            updateAnalysisStatus(
                "analyzing"
            );


            console.log(
                "================================"
            );

            console.log(
                "STARTING BICEP CURL FORM ANALYSIS"
            );

            console.log(
                "================================"
            );


            const analyzedReps =
                reps
                    .map(
                        (rep) => {

                            try {

                                return analyzeBicepCurlRep(
                                    rep,
                                    poseHistory
                                );

                            }

                            catch (error) {

                                console.error(
                                    `Failed to analyze bicep curl rep ${rep?.repNumber ??
                                    "unknown"
                                    }:`,
                                    error
                                );


                                return null;

                            }

                        }
                    )
                    .filter(
                        Boolean
                    );


            // ==================================================
            // STORE ANALYZED CURL REPS
            // ==================================================

            setAnalyzedReps(
                analyzedReps
            );

            updateAnalyzerMetrics(analyzedReps);

            console.log(
                "================================"
            );

            console.log(
                "BICEP CURL REP DETECTION RESULT"
            );

            console.log(
                "================================"
            );


            console.log(
                "Total reps detected:",
                reps.length
            );


            // ==================================================
            // PRINT EVERY CURL REP
            // ==================================================

            reps.forEach(
                (rep) => {

                    console.log(
                        `REP ${rep.repNumber}`
                    );


                    console.log(
                        "------------------------------"
                    );


                    console.log(
                        "Side:",
                        rep.primarySide ??
                        rep.side ??
                        "Unavailable"
                    );


                    console.log(
                        "Start:",
                        Number.isFinite(
                            rep.startTime
                        )
                            ? rep.startTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Top:",
                        Number.isFinite(
                            rep.topTime
                        )
                            ? rep.topTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Bottom:",
                        Number.isFinite(
                            rep.bottomTime
                        )
                            ? rep.bottomTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "End:",
                        Number.isFinite(
                            rep.endTime
                        )
                            ? rep.endTime.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Duration:",
                        Number.isFinite(
                            rep.duration
                        )
                            ? rep.duration.toFixed(2) +
                            " s"
                            : "Unavailable"
                    );


                    console.log(
                        "Top elbow angle:",
                        Number.isFinite(
                            rep.topElbowAngle
                        )
                            ? rep.topElbowAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Bottom elbow angle:",
                        Number.isFinite(
                            rep.bottomElbowAngle
                        )
                            ? rep.bottomElbowAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "ROM:",
                        Number.isFinite(
                            rep.rom
                        )
                            ? rep.rom.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Top frame:",
                        rep.topIndex ?? "Unavailable"
                    );

                    console.log(
                        "Bottom frame:",
                        rep.bottomIndex ?? "Unavailable"
                    );


                    console.log("");

                }
            );


            // ==================================================
            // COMPLETE CURL DATA
            // ==================================================

            console.log(
                "Complete reps:",
                reps
            );


            // ==================================================
            // BICEP CURL FORM ANALYSIS COMPLETE
            // ==================================================

            console.log(
                "================================"
            );

            console.log(
                "BICEP CURL FORM ANALYSIS RESULTS"
            );

            console.log(
                "================================"
            );


            analyzedReps.forEach(
                (rep) => {

                    console.log(
                        `REP ${rep.repNumber}`
                    );


                    console.log(
                        "------------------------------"
                    );


                    console.log(
                        "Side:",
                        rep.side ??
                        "Unavailable"
                    );


                    console.log(
                        "Duration:",
                        Number.isFinite(
                            rep.duration
                        )
                            ? rep.duration.toFixed(2) +
                            " seconds"
                            : "Unavailable"
                    );


                    console.log(
                        "Top elbow angle:",
                        Number.isFinite(
                            rep.topAngle
                        )
                            ? rep.topAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Bottom elbow angle:",
                        Number.isFinite(
                            rep.bottomAngle
                        )
                            ? rep.bottomAngle.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "ROM:",
                        Number.isFinite(
                            rep.rom
                        )
                            ? rep.rom.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Elbow stability score:",
                        Number.isFinite(
                            rep.elbowStability?.score
                        )
                            ? rep.elbowStability.score.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Maximum elbow drift:",
                        Number.isFinite(
                            rep.elbowStability?.maxDrift
                        )
                            ? rep.elbowStability.maxDrift.toFixed(3)
                            : "Unavailable"
                    );


                    console.log(
                        "Torso score:",
                        Number.isFinite(
                            rep.torso?.score
                        )
                            ? rep.torso.score.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Maximum torso lean:",
                        Number.isFinite(
                            rep.torso?.maxLean
                        )
                            ? rep.torso.maxLean.toFixed(1) +
                            "°"
                            : "Unavailable"
                    );


                    console.log(
                        "Total ROM score:",
                        Number.isFinite(
                            rep.totalRom?.score
                        )
                            ? rep.totalRom.score.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Tempo score:",
                        Number.isFinite(
                            rep.tempo?.score
                        )
                            ? rep.tempo.score.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Form score:",
                        Number.isFinite(
                            rep.formScore
                        )
                            ? rep.formScore.toFixed(1)
                            : "Unavailable"
                    );


                    console.log(
                        "Confidence:",
                        Number.isFinite(
                            rep.confidence
                        )
                            ? rep.confidence.toFixed(1) +
                            "%"
                            : "Unavailable"
                    );


                    console.log(
                        "Feedback:",
                        Array.isArray(
                            rep.feedback
                        )
                            ? rep.feedback.join(
                                " | "
                            )
                            : "Unavailable"
                    );


                    console.log("");

                }
            );


            console.log(
                "Analyzed curl reps:",
                analyzedReps
            );


            // ==================================================
            // MARK CURL DETECTION COMPLETE
            // ==================================================

            setIsVideoAnalysisComplete(
                true
            );


            setIsProcessingVideo(
                false
            );


            updateAnalysisStatus(
                "complete"
            );


            console.log(
                "================================"
            );

            console.log(
                "BICEP CURL ANALYSIS COMPLETE"
            );

            console.log(
                "================================"
            );


            return;

        }


        // ====================================================
        // UNKNOWN EXERCISE
        // ====================================================

        console.error(
            "Unknown exercise:",
            getSelectedExercise()
        );


        updateAnalysisStatus(
            "error"
        );

}

video.addEventListener("ended", finishCurrentAnalysis);

// ============================================================
// NAVBAR / MOBILE NAVIGATION
// ============================================================

const navMenuToggle =
    document.querySelector(".nav-menu-toggle");

const mobileNav =
    document.getElementById("mobileNav");

const mobileNavLinks =
    document.querySelectorAll(".mobile-nav-links a");

const mobileNavCTA =
    document.querySelector(".mobile-nav-cta");


function setMobileNavState(isOpen) {

    if (!navMenuToggle || !mobileNav) {
        return;
    }

    navMenuToggle.classList.toggle(
        "is-open",
        isOpen
    );

    mobileNav.classList.toggle(
        "is-open",
        isOpen
    );

    navMenuToggle.setAttribute(
        "aria-expanded",
        String(isOpen)
    );

    navMenuToggle.setAttribute(
        "aria-label",
        isOpen
            ? "Close navigation menu"
            : "Open navigation menu"
    );

    mobileNav.setAttribute(
        "aria-hidden",
        String(!isOpen)
    );
    mobileNav.inert = !isOpen;

    document.body.classList.toggle(
        "mobile-nav-open",
        isOpen
    );
}


function closeMobileNav() {
    setMobileNavState(false);
}


if (navMenuToggle && mobileNav) {

    navMenuToggle.addEventListener(
        "click",
        () => {

            const isOpen =
                navMenuToggle.getAttribute(
                    "aria-expanded"
                ) === "true";

            setMobileNavState(!isOpen);
        }
    );


    mobileNavLinks.forEach((link) => {

        link.addEventListener(
            "click",
            () => {

                const href = link.getAttribute("href");

                // Close menu for same-page navigation.
                if (href && href.startsWith("#")) {
                    closeMobileNav();
                }

                // For page navigation such as history.html,
                // let the browser navigate naturally.
            }
        );

    });


    if (mobileNavCTA) {

        mobileNavCTA.addEventListener(
            "click",
            () => {
                closeMobileNav();
            }
        );

    }


    document.addEventListener(
        "keydown",
        (event) => {

            if (event.key === "Escape") {
                closeMobileNav();
            }

        }
    );


    document.addEventListener(
        "click",
        (event) => {

            if (!mobileNav.classList.contains("is-open")) {
                return;
            }

            const clickedInsideHeader =
                event.target.closest(".site-header");

            if (!clickedInsideHeader) {
                closeMobileNav();
            }

        }
    );


    window.addEventListener(
        "resize",
        () => {

            if (window.innerWidth > 950) {
                closeMobileNav();
            }

        }
    );

}
// ============================================================
// HERO METRIC ANIMATION
// ============================================================

function animateHeroMetrics() {

    const formScore = document.getElementById("heroFormScore");
    const kneeAngle = document.getElementById("heroKneeAngle");

    if (!formScore || !kneeAngle) {
        return;
    }

    const formScoreTarget = 96;
    const kneeAngleTarget = 82;

    const animationDuration = 1600;
    const startTime = performance.now();

    formScore.textContent = "0";
    kneeAngle.textContent = "0°";

    function easeOutCubic(progress) {
        return 1 - Math.pow(1 - progress, 3);
    }

    function updateRing(score) {

        formScore.style.background = `
            radial-gradient(
                circle,
                rgba(255, 255, 255, 0.98) 0 62%,
                transparent 63%
            ),
            conic-gradient(
                #B3E0DA 0 ${score}%,
                rgba(151, 211, 205, 0.24) ${score}% 100%
            )
        `;
    }

    function animate(currentTime) {

        const elapsed = currentTime - startTime;

        const rawProgress = Math.min(
            elapsed / animationDuration,
            1
        );

        const progress = easeOutCubic(rawProgress);

        const currentScore = Math.round(
            formScoreTarget * progress
        );

        const currentAngle = Math.round(
            kneeAngleTarget * progress
        );

        formScore.textContent = currentScore;
        updateRing(currentScore);

        kneeAngle.textContent = `${currentAngle}°`;

        if (rawProgress < 1) {

            requestAnimationFrame(animate);

        } else {

            formScore.textContent = "96";
            kneeAngle.textContent = "82°";

            updateRing(96);
        }
    }

    requestAnimationFrame(animate);
}


// Start hero metric animation.
animateHeroMetrics();


// ============================================================
// ANALYZER WORKSPACE — TWO-STATE UI (v2)
// ============================================================

const fileNameElement = document.getElementById("fileName");
const fileMetaElement = document.getElementById("fileMeta");
const dropErrorElement = document.getElementById("dropError");
const replaceVideoButton = document.getElementById("replaceVideoBtn");
const removeVideoButton = document.getElementById("removeVideoBtn");
const analyzeAnotherButton = document.getElementById("analyzeAnotherBtn");
const retryVideoButton = document.getElementById("retryVideoBtn");
const progressElement = document.querySelector(".ws-progress");
const videoStageElement = video.closest(".video-stage");

const scoreSummaryElement = document.getElementById("scoreSummary");
const heroChipsElement = document.getElementById("heroChips");
const repDotsElement = document.getElementById("repDots");
const repStripElement = document.getElementById("repStrip");
const insightCountsElement = document.getElementById("insightCounts");
const priorityFixElement = document.getElementById("priorityFix");
const priorityTextElement = document.getElementById("priorityText");

let resultsAnimated = false;
let landmarkerHasBeenUsed = false;


// ---------- helpers ----------

function setText(element, text) {
    if (element) element.textContent = text;
}

function formatDuration(seconds) {
    const total = Math.floor(seconds);
    const m = Math.floor(total / 60);
    const s = String(total % 60).padStart(2, "0");
    return `${m}:${s}`;
}

function formatSize(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function scrollWorkspaceIntoView() {
    analyzerWorkspace?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function showDropError(message) {
    if (!dropErrorElement) return;
    dropErrorElement.textContent = message;
    dropErrorElement.hidden = false;
}

function hideDropError() {
    if (dropErrorElement) dropErrorElement.hidden = true;
}

function tierOf(score) {
    return score >= 75 ? "high" : score >= 60 ? "mid" : "low";
}

function verdictOf(score) {
    return score >= 90 ? "Excellent"
        : score >= 75 ? "Good"
            : score >= 60 ? "Fair"
                : "Needs work";
}


// ---------- reset ----------

function resetResultsUI() {

    resetSaveButton();

    lastClassificationResult = null;
    lastClassificationMetadata = null;
    awaitingExerciseConfirmation = false;
    const recognitionPanel = document.getElementById("exerciseRecognitionPanel");
    if (recognitionPanel) recognitionPanel.hidden = true;
    const classificationReport = document.getElementById("classificationReport");
    if (classificationReport) { classificationReport.hidden = true; classificationReport.replaceChildren(); }
    const exportButton = document.getElementById("exportLabeledPoseBtn");
    if (exportButton) exportButton.hidden = true;

    lastLiveWorkoutDuration = null;
    liveWorkoutStartedAt = null;
    lastLiveDetectionFrame = 0;
    lastLiveRepCount = 0;
    lastPlankSummary = null;
    lastExpandedSummary = null;
    lastAnalysisDurationSeconds = null;
    setLiveWorkoutStartedAt(null);
    setLastLiveTimestamp(-1);

    if (liveTimerInterval) {
        clearInterval(liveTimerInterval);
        liveTimerInterval = null;
    }

    if (liveDetectionInterval) {
        clearInterval(liveDetectionInterval);
        liveDetectionInterval = null;
    }

    resultsAnimated = false;
    latestAnalyzedReps = [];

    setText(repCountElement, "0");
    setText(formScoreElement, "—");
    setText(rangeOfMotionElement, "—");
    setText(tempoElement, "—");
    setExerciseResultPresentation(getSelectedExercise());
    updateExerciseScoreStats([]);
    const romLabel = document.getElementById("rangeOfMotionLabel");
    const tempoLabel = document.getElementById("tempoLabel");
    if (romLabel) romLabel.textContent = "Range of motion";
    if (tempoLabel) tempoLabel.textContent = "Tempo";
    const curlErrorElement = document.getElementById("analysisErrorMessage");
    if (curlErrorElement) {
        curlErrorElement.textContent =
            "This can happen when the angle, framing or lighting isn't ideal, or if something went wrong during analysis. Try again with:";
    }
    setAnalysisErrorGuidance();

    scoreRingElement?.style.setProperty("--score", "0");

    if (analyzerWorkspace) delete analyzerWorkspace.dataset.tier;

    setText(scoreVerdictElement, "Measuring…");
    setText(scoreSummaryElement, "Tracking every joint as the video plays.");

    [heroChipsElement, repDotsElement, repStripElement,
        insightCountsElement, analysisFeedbackText].forEach((el) => {
            if (el) el.innerHTML = "";
        });

    if (priorityFixElement) priorityFixElement.hidden = true;

    progressElement?.style.setProperty("--progress", "0");

    setText(liveRepCountElement, "0");
    if (liveRepLabelElement) liveRepLabelElement.textContent = getSelectedExercise() === "plank" ? "Valid hold" : "Repetitions";
    if (liveBestHoldElement) liveBestHoldElement.textContent = "0:00";
    if (liveBestHoldMetric) liveBestHoldMetric.hidden = getSelectedExercise() !== "plank";
    setText(liveJointAngleElement, "—");
    setText(liveWorkoutTimerElement, "0:00");
    setLiveTrackingStatus("Waiting");
    setText(
        liveCoachingCueElement,
        "Start the camera, position yourself in view, then begin your workout."
    );
    const plankSummary = document.getElementById("plankSummary");
    const repBreakdown = document.querySelector(".rs-reps");
    if (plankSummary) { plankSummary.hidden = true; plankSummary.innerHTML = ""; }
    const exerciseSummary = document.getElementById("exerciseSummary");
    if (exerciseSummary) { exerciseSummary.hidden = true; exerciseSummary.innerHTML = ""; }
    if (repBreakdown) repBreakdown.hidden = false;
    const resultRepLabel = document.getElementById("repCountLabel");
    if (resultRepLabel) resultRepLabel.textContent = "Reps";
}


// ---------- count-up animation ----------

function animateMetricValue(element, onFrame) {

    if (!element) return;

    const finalText = element.textContent.trim();
    const match = finalText.match(/^(-?\d+(?:\.\d+)?)(.*)$/);

    if (!match) return;

    const target = parseFloat(match[1]);
    const suffix = match[2];
    const decimals = (match[1].split(".")[1] || "").length;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        onFrame?.(target);
        return;
    }

    const duration = 1100;
    const start = performance.now();

    function frame(now) {

        const t = Math.min((now - start) / duration, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        const value = target * eased;

        element.textContent = value.toFixed(decimals) + suffix;
        onFrame?.(value);

        if (t < 1) {
            requestAnimationFrame(frame);
        } else {
            element.textContent = finalText;
            onFrame?.(target);
        }
    }

    requestAnimationFrame(frame);
}

function animateMetricValues() {

    if (resultsAnimated) return;
    resultsAnimated = true;

    animateMetricValue(repCountElement);
    animateMetricValue(rangeOfMotionElement);
    animateMetricValue(tempoElement);

    animateMetricValue(formScoreElement, (value) => {
        scoreRingElement?.style.setProperty(
            "--score",
            Math.min(100, value).toFixed(1)
        );
    });
}


// ---------- render the finished report ----------

function renderInsights() {

    const list = analysisFeedbackText;

    const fixes = [...list.querySelectorAll(".is-correction")];
    const goods = [...list.querySelectorAll(".is-positive")];

    const makeLabel = (kind, text) => {
        const label = document.createElement("div");
        label.className = `rs-group-label rs-group-label--${kind}`;
        label.textContent = text;
        return label;
    };

    if (fixes.length) list.appendChild(makeLabel("fix", `Fix next · ${fixes.length}`));
    if (goods.length) list.appendChild(makeLabel("good", `Doing well · ${goods.length}`));

    insightCountsElement.innerHTML = "";

    if (fixes.length) {
        const chip = document.createElement("span");
        chip.className = "rs-count rs-count--fix";
        chip.textContent = `${fixes.length} to refine`;
        insightCountsElement.appendChild(chip);
    }

    if (goods.length) {
        const chip = document.createElement("span");
        chip.className = "rs-count rs-count--good";
        chip.textContent = `${goods.length} strong`;
        insightCountsElement.appendChild(chip);
    }

    if (fixes.length) {
        priorityTextElement.textContent = fixes[0].textContent;
        priorityFixElement.hidden = false;
    } else {
        priorityFixElement.hidden = true;
    }

    return { fixes, goods };
}

// ---------- per-rep breakdown ----------

const repDetailElement = document.getElementById("repDetail");

let latestRawReps = [];     // raw detector output (start / bottom / end times)
let repRecords = [];        // analyzed + raw data merged, one entry per rep
let segmentWatcher = null;

const esc = (value) =>
    String(value).replace(/[&<>"']/g, (c) => (
        { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));

function num(value) {
    if (value == null || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function confidenceOf(rep) {
    const c = rep.confidence;
    if (typeof c === "number") return c <= 1 ? c * 100 : c;
    if (c && Number.isFinite(c.overall)) return c.overall * 100;
    return null;
}

function formatClock(seconds) {
    const m = Math.floor(seconds / 60);
    const s = (seconds % 60).toFixed(1).padStart(4, "0");
    return `${m}:${s}`;
}

function isPositiveFeedback(text) {
    const t = text.toLowerCase();
    return t.startsWith("good ") || t.startsWith("great ") ||
        t.startsWith("excellent ") || t.includes("good squat mechanics");
}

function isCorrectionFeedback(text) {
    return /^(try to|keep your|tracking is unclear|tracking lost|position adjustment|your left\/right|body-line deviation reached)/i.test(text.trim());
}

function formatTile(value, fmt, showMissing = false) {

    if (fmt === "text") {
        if (value == null || value === "") return showMissing ? "Not measured" : null;
        const text = String(value);
        return text.charAt(0).toUpperCase() + text.slice(1);
    }

    const n = num(value);
    if (n === null) return showMissing ? "Not measured" : null;

    switch (fmt) {
        case "deg": return `${n.toFixed(1)}°`;
        case "ratio": return n.toFixed(3);
        case "sec": return `${n.toFixed(2)}s`;
        case "pct": return `${Math.round(n)}%`;
        default: return n.toFixed(1);
    }
}

// What to show for each exercise. A row or tile is skipped automatically
// if the rep has no value for it, so a missing field never breaks the UI.
const REP_METRICS = {

    squat: {
        mid: "bottomTime",
        phases: ["Descent", "Ascent"],
        scores: [
            { label: "Depth", short: "Depth", get: (r) => r.depthScore },
            { label: "Hip position", short: "Hip", get: (r) => r.hipScore },
            { label: "Torso control", short: "Torso", get: (r) => r.torsoScore },
            { label: "Bottom stability", short: "Stability", get: (r) => r.bottomStabilityScore }
        ],
        tiles: [
            { label: "Knee angle", fmt: "deg", get: (r) => r.primaryKneeAngle ?? r.bottomKneeAngle },
            { label: "Hip angle", fmt: "deg", get: (r) => r.primaryHipAngle },
            { label: "Torso angle", fmt: "deg", get: (r) => r.torsoAngle },
            { label: "Depth ratio", fmt: "ratio", get: (r) => r.depthRatio },
            { label: "Hip asymmetry", fmt: "deg", get: (r) => r.hipDifference },
            { label: "Duration", fmt: "sec", get: (r) => r.duration },
            { label: "Camera side", fmt: "text", get: (r) => r.primarySide },
            { label: "Tracking confidence", fmt: "pct", get: confidenceOf }
        ]
    },

    "bicep-curl": {
        mid: "topTime",
        phases: ["Curl up", "Lower"],
        scores: [
            { label: "Elbow stability", short: "Elbow", get: (r) => r.elbowStability?.score },
            { label: "Torso control", short: "Torso", get: (r) => r.torso?.score },
            { label: "Range of motion", short: "ROM", get: (r) => r.totalRom?.score },
            { label: "Tempo", short: "Tempo", get: (r) => r.tempo?.score }
        ],
        tiles: [
            { label: "Top elbow angle", fmt: "deg", get: (r) => r.topAngle ?? r.topElbowAngle },
            { label: "Bottom elbow angle", fmt: "deg", get: (r) => r.bottomAngle ?? r.bottomElbowAngle },
            { label: "Range of motion", fmt: "deg", get: (r) => r.rom },
            { label: "Max elbow drift", fmt: "ratio", get: (r) => r.elbowStability?.maxDrift },
            { label: "Max torso lean", fmt: "deg", get: (r) => r.torso?.maxLean },
            { label: "Duration", fmt: "sec", get: (r) => r.duration },
            { label: "Arm", fmt: "text", get: (r) => r.side ?? r.primarySide },
            { label: "Tracking confidence", fmt: "pct", get: confidenceOf }
        ]
    },

    "push-up": {
        mid: "bottomTime", phases: ["Lowering", "Rising"], scores: [],
        tiles: [
            { label: "Top elbow angle", fmt: "deg", get: (r) => r.metrics?.topElbowAngle, showMissing: true },
            { label: "Bottom elbow angle", fmt: "deg", get: (r) => r.metrics?.bottomElbowAngle, showMissing: true },
            { label: "Bottom shoulder angle", fmt: "deg", get: (r) => r.metrics?.bottomShoulderAngle, showMissing: true },
            { label: "Elbow angle range", fmt: "deg", get: (r) => r.metrics?.elbowAngleRange, showMissing: true },
            { label: "Mean body-line deviation", fmt: "ratio", get: (r) => r.metrics?.meanBodyLineDeviation, showMissing: true },
            { label: "Maximum body-line deviation", fmt: "ratio", get: (r) => r.metrics?.maxBodyLineDeviation, showMissing: true },
            { label: "Lowering duration", fmt: "sec", get: (r) => r.metrics?.descentDurationSeconds, showMissing: true },
            { label: "Rising duration", fmt: "sec", get: (r) => r.metrics?.ascentDurationSeconds, showMissing: true },
            { label: "Tracking confidence", fmt: "pct", get: confidenceOf, showMissing: true }
        ]
    },

    lunge: {
        mid: "bottomTime", phases: ["Descent", "Return"], scores: [],
        tiles: [
            { label: "Tracked front leg", fmt: "text", get: (r) => r.side, showMissing: true },
            { label: "Front knee at start", fmt: "deg", get: (r) => r.metrics?.frontKneeAngleAtStart, showMissing: true },
            { label: "Front knee at bottom", fmt: "deg", get: (r) => r.metrics?.frontKneeAngleAtBottom, showMissing: true },
            { label: "Rear knee at bottom", fmt: "deg", get: (r) => r.metrics?.rearKneeAngleAtBottom, showMissing: true },
            { label: "Minimum hip angle", fmt: "deg", get: (r) => r.metrics?.hipAngleMinimum, showMissing: true },
            { label: "Maximum hip angle", fmt: "deg", get: (r) => r.metrics?.hipAngleMaximum, showMissing: true },
            { label: "Torso inclination change", fmt: "deg", get: (r) => r.metrics?.torsoInclinationChange, showMissing: true },
            { label: "Descent duration", fmt: "sec", get: (r) => r.metrics?.descentDurationSeconds, showMissing: true },
            { label: "Return duration", fmt: "sec", get: (r) => r.metrics?.ascentDurationSeconds, showMissing: true },
            { label: "Tracking confidence", fmt: "pct", get: confidenceOf, showMissing: true }
        ]
    },

    deadlift: {
        mid: "lockoutTime", phases: ["Lift", "Lowering"], scores: [],
        tiles: [
            { label: "Hip angle at start", fmt: "deg", get: (r) => r.metrics?.startHipAngle, showMissing: true },
            { label: "Hip angle at lockout", fmt: "deg", get: (r) => r.metrics?.lockoutHipAngle, showMissing: true },
            { label: "Hip-angle range", fmt: "deg", get: (r) => Number.isFinite(r.metrics?.maximumHipAngle) && Number.isFinite(r.metrics?.minimumHipAngle) ? r.metrics.maximumHipAngle - r.metrics.minimumHipAngle : null, showMissing: true },
            { label: "Knee angle at start", fmt: "deg", get: (r) => r.metrics?.startKneeAngle, showMissing: true },
            { label: "Minimum knee angle", fmt: "deg", get: (r) => r.metrics?.minimumKneeAngle, showMissing: true },
            { label: "Maximum knee angle", fmt: "deg", get: (r) => r.metrics?.maximumKneeAngle, showMissing: true },
            { label: "Torso inclination at start", fmt: "deg", get: (r) => r.metrics?.torsoInclinationAtStart, showMissing: true },
            { label: "Torso inclination at lockout", fmt: "deg", get: (r) => r.metrics?.torsoInclinationAtLockout, showMissing: true },
            { label: "Torso inclination change", fmt: "deg", get: (r) => r.metrics?.torsoInclinationChange, showMissing: true },
            { label: "Lifting duration", fmt: "sec", get: (r) => r.metrics?.liftingDurationSeconds, showMissing: true },
            { label: "Lowering duration", fmt: "sec", get: (r) => r.metrics?.loweringDurationSeconds, showMissing: true },
            { label: "Lockout pause", fmt: "sec", get: (r) => r.metrics?.pauseDurationSeconds, showMissing: true },
            { label: "Mean landmark visibility score", fmt: "pct", get: confidenceOf, showMissing: true }
        ]
    },

    "shoulder-press": {
        mid: "topTime", phases: ["Pressing", "Lowering"], scores: [],
        tiles: [
            { label: "Left bottom elbow angle", fmt: "deg", get: (r) => r.metrics?.leftBottomElbowAngle, showMissing: true },
            { label: "Right bottom elbow angle", fmt: "deg", get: (r) => r.metrics?.rightBottomElbowAngle, showMissing: true },
            { label: "Left top elbow angle", fmt: "deg", get: (r) => r.metrics?.leftTopElbowAngle, showMissing: true },
            { label: "Right top elbow angle", fmt: "deg", get: (r) => r.metrics?.rightTopElbowAngle, showMissing: true },
            { label: "Left shoulder angle at top", fmt: "deg", get: (r) => r.metrics?.leftShoulderAngleAtTop, showMissing: true },
            { label: "Right shoulder angle at top", fmt: "deg", get: (r) => r.metrics?.rightShoulderAngleAtTop, showMissing: true },
            { label: "Left arm elevation", fmt: "deg", get: (r) => r.metrics?.leftArmElevationMax, showMissing: true },
            { label: "Right arm elevation", fmt: "deg", get: (r) => r.metrics?.rightArmElevationMax, showMissing: true },
            { label: "Top elbow-angle difference", fmt: "deg", get: (r) => r.metrics?.topElbowAngleDifference, showMissing: true },
            { label: "Arm-elevation difference", fmt: "deg", get: (r) => r.metrics?.armElevationDifference, showMissing: true },
            { label: "Pressing duration", fmt: "sec", get: (r) => r.metrics?.pressingDurationSeconds, showMissing: true },
            { label: "Lowering duration", fmt: "sec", get: (r) => r.metrics?.loweringDurationSeconds, showMissing: true },
            { label: "Tracking confidence", fmt: "pct", get: confidenceOf, showMissing: true }
        ]
    }
};

function radarSVG(axes, showAverage) {

    const n = axes.length;
    const cx = 140, cy = 118, r = 78;

    const angleOf = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n;

    const point = (i, value, radius = r) => {
        const rr = (radius * Math.max(0, Math.min(100, value))) / 100;
        return [cx + rr * Math.cos(angleOf(i)), cy + rr * Math.sin(angleOf(i))];
    };

    const fmt = (p) => p.map((c) => c.toFixed(1)).join(",");

    const poly = (values) => values.map((v, i) => fmt(point(i, v))).join(" ");

    const rings = [25, 50, 75, 100]
        .map((p) => `<polygon class="ring" points="${poly(axes.map(() => p))}"/>`)
        .join("");

    const spokes = axes
        .map((_, i) => {
            const [x, y] = point(i, 100);
            return `<line class="axis" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
        })
        .join("");

    const average = showAverage
        ? `<polygon class="avg" points="${poly(axes.map((a) => a.avg ?? a.value))}"/>`
        : "";

    const dots = axes
        .map((a, i) => {
            const [x, y] = point(i, a.value);
            return `<circle class="dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5"/>`;
        })
        .join("");

    const labels = axes
        .map((a, i) => {
            const cos = Math.cos(angleOf(i));
            const x = cx + (r + 18) * cos;
            const y = cy + (r + 18) * Math.sin(angleOf(i)) + 4;
            const anchor = cos > 0.3 ? "start" : cos < -0.3 ? "end" : "middle";
            return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}">${esc(a.short)}</text>`;
        })
        .join("");

    return `<svg viewBox="0 0 280 240" role="img" aria-label="Score profile for this rep">
        ${rings}${spokes}${average}
        <polygon class="shape" points="${poly(axes.map((a) => a.value))}"/>
        ${dots}${labels}
    </svg>`;
}

function watchRep(start, end) {

    if (segmentWatcher) {
        video.removeEventListener("timeupdate", segmentWatcher);
        segmentWatcher = null;
    }

    video.pause();
    video.currentTime = Math.max(0, start - 0.15);

    // the skeleton is only drawn live during analysis
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (Number.isFinite(end)) {

        segmentWatcher = () => {
            if (video.currentTime >= end + 0.1) {
                video.pause();
                video.removeEventListener("timeupdate", segmentWatcher);
                segmentWatcher = null;
            }
        };

        video.addEventListener("timeupdate", segmentWatcher);
    }

    video.play().catch(() => { });

    if (window.innerWidth <= 950) {
        document.querySelector(".ws-video-card")
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
}

function renderRepDetail(index) {

    const rec = repRecords[index];

    if (!rec || !repDetailElement) return;

    const d = rec.data;
    const cfg = REP_METRICS[getSelectedExercise()] ?? REP_METRICS.squat;
    const multi = repRecords.length > 1;

    const formScore = num(d.formScore);
    const tier = formScore !== null ? tierOf(formScore) : "mid";

    // ----- score breakdown -----

    const axes = cfg.scores
        .map((s) => {

            const value = num(s.get(d));

            const others = repRecords
                .map((r) => num(s.get(r.data)))
                .filter((v) => v !== null);

            const avg = others.length
                ? others.reduce((sum, v) => sum + v, 0) / others.length
                : null;

            return { ...s, value, avg };
        })
        .filter((s) => s.value !== null);

    const rowsHTML = axes.map((a) => `
        <div class="rd-row" data-tier="${tierOf(a.value)}">
            <div class="rd-row-top">
                <span>${esc(a.label)}</span>
                <strong>${Math.round(a.value)}</strong>
            </div>
            <div class="rd-track">
                <i style="--w:${Math.max(2, Math.min(100, a.value)).toFixed(1)}"></i>
                ${multi && a.avg !== null
            ? `<b style="--a:${Math.max(0, Math.min(100, a.avg)).toFixed(1)}" title="Set average ${Math.round(a.avg)}"></b>`
            : ""}
            </div>
        </div>`).join("");

    const bodyHTML = axes.length
        ? `<div class="rd-body">
               ${axes.length >= 3
            ? `<div class="rd-radar">${radarSVG(axes, multi)}</div>`
            : ""}
               <div class="rd-bars">
                   ${rowsHTML}
                   ${multi ? `<p class="rd-legend"><b></b> Your average across all reps</p>` : ""}
               </div>
           </div>`
        : "";

    // ----- timing -----

    const t0 = num(d.startTime);
    const t1 = num(d.endTime);
    const tm = num(d[cfg.mid]);

    const duration =
        num(d.duration) ??
        (t0 !== null && t1 !== null ? t1 - t0 : null);

    const timeText = [
        t0 !== null && t1 !== null
            ? `${formatClock(t0)} – ${formatClock(t1)}`
            : null,
        duration !== null ? `${duration.toFixed(1)}s` : null
    ].filter(Boolean).join(" · ");

    const seekTo = [t0, tm].find((v) => v !== null);

    const phasesHTML =
        t0 !== null && tm !== null && t1 !== null && t0 < tm && tm < t1
            ? `<div class="rd-section">
                   <span class="ws-label">Tempo split</span>
                   <div class="rd-phase-bar">
                       <span style="flex:${(tm - t0).toFixed(2)}"><b>${cfg.phases[0]}</b>${(tm - t0).toFixed(1)}s</span>
                       <span style="flex:${(t1 - tm).toFixed(2)}"><b>${cfg.phases[1]}</b>${(t1 - tm).toFixed(1)}s</span>
                   </div>
               </div>`
            : "";

    // ----- measurements -----

    const tiles = cfg.tiles
        .map((t) => ({ label: t.label, text: formatTile(t.get(d), t.fmt, t.showMissing) }))
        .filter((t) => t.text !== null);

    const tilesHTML = tiles.length
        ? `<div class="rd-section">
               <span class="ws-label">Measurements</span>
               <div class="rd-tiles">
                   ${tiles.map((t) => `<div class="rd-tile"><span>${esc(t.label)}</span><strong>${esc(t.text)}</strong></div>`).join("")}
               </div>
           </div>`
        : "";

    // ----- notes for this rep -----

    const notes = (Array.isArray(d.feedback) ? d.feedback : [])
        .filter((t) => typeof t === "string" && t.trim().length > 0);

    const fixes = notes.filter(isCorrectionFeedback);
    const goods = notes.filter(isPositiveFeedback);
    const observations = notes.filter((text) => !isCorrectionFeedback(text) && !isPositiveFeedback(text));

    const noteHTML = (text, kind) =>
        `<div class="rd-note ${kind === "positive" ? "is-positive" : kind === "correction" ? "is-correction" : "is-observation"}"><i>${kind === "positive" ? "✓" : kind === "correction" ? "!" : "·"}</i><span>${esc(text)}</span></div>`;

    const notesHTML = notes.length
        ? `<div class="rd-section">
               <span class="ws-label">Coach notes for this rep</span>
               <div class="rd-notes">
                   ${fixes.map((t) => noteHTML(t, "correction")).join("")}
                   ${goods.map((t) => noteHTML(t, "positive")).join("")}
                   ${observations.map((t) => noteHTML(t, "observation")).join("")}
               </div>
           </div>`
        : "";

    const emptyHTML = !axes.length && !tiles.length
        ? `<p class="rd-empty">No detailed measurements were returned for this rep.</p>`
        : "";

    repDetailElement.innerHTML = `
        <div class="rd" data-tier="${tier}">

            <div class="rd-head">

                <div class="rd-title">
                    <span class="ws-label">Rep ${index + 1} of ${repRecords.length}</span>
                    <h5>Rep ${esc(rec.n)}${formScore !== null ? `<span class="rd-badge">${verdictOf(formScore)}</span>` : ""}</h5>
                    ${timeText ? `<p class="rd-time">${timeText}</p>` : ""}
                    ${seekTo !== undefined && analyzerWorkspace?.dataset.inputMode !== "camera"
            ? `<button type="button" class="rd-watch">
                               <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z"/></svg>
                               Watch this rep
                           </button>`
            : ""}
                </div>

                ${formScore !== null
            ? `<div class="rd-score"><strong>${formScore.toFixed(1)}</strong><span>form score</span></div>`
            : ""}

            </div>

            ${bodyHTML}${phasesHTML}${tilesHTML}${notesHTML}${emptyHTML}

        </div>`;

    repDetailElement.querySelector(".rd-watch")
        ?.addEventListener("click", () => watchRep(seekTo, t1));
}

function selectRep(index) {

    repStripElement.querySelectorAll(".rs-rep").forEach((card, i) => {
        card.classList.toggle("is-active", i === index);
        card.setAttribute("aria-pressed", String(i === index));
    });

    renderRepDetail(index);
}

function renderRepBreakdown(reps) {

    // dots under the rep count
    repDotsElement.innerHTML = "";
    reps.slice(0, 12).forEach(() => repDotsElement.appendChild(document.createElement("i")));

    if (reps.length > 12) {
        const more = document.createElement("span");
        more.textContent = `+${reps.length - 12}`;
        repDotsElement.appendChild(more);
    }

    // merge analyzed reps with the raw detector output (times, bottom angle, ...)
    repRecords = reps.map((analyzed, i) => {

        const n = analyzed.repNumber ?? i + 1;

        const raw =
            latestRawReps.find((r) => r.repNumber === n) ??
            latestRawReps[i] ??
            {};

        return { n, data: { ...raw, ...analyzed } };
    });

    // best / lowest chips
    const scored = repRecords
        .map((rec) => ({ n: rec.n, score: num(rec.data.formScore) }))
        .filter((item) => item.score !== null);

    heroChipsElement.innerHTML = "";

    if (scored.length > 1) {

        const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
        const low = scored.reduce((a, b) => (b.score < a.score ? b : a));

        const addChip = (label, item) => {
            const chip = document.createElement("span");
            chip.className = "rs-chip";
            chip.innerHTML = `<b>${label}</b> Rep ${item.n} · ${item.score.toFixed(1)}`;
            heroChipsElement.appendChild(chip);
        };

        addChip("Best", best);
        if (low.n !== best.n) addChip("Lowest", low);
    }

    // rep selector
    repStripElement.innerHTML = "";

    repRecords.forEach((rec, i) => {

        const score = num(rec.data.formScore);

        const card = document.createElement("button");
        card.type = "button";
        card.className = "rs-rep";
        card.setAttribute("aria-label", `Show details for rep ${rec.n}`);

        if (score !== null) card.dataset.tier = tierOf(score);

        card.innerHTML = `
            <span class="rs-rep-n">Rep ${esc(rec.n)}</span>
            <span class="rs-rep-bar"><i style="--h:${score !== null ? Math.max(4, Math.min(100, score)) : 0}"></i></span>
            <strong>${score !== null ? Math.round(score) : "–"}</strong>`;

        card.addEventListener("click", () => selectRep(i));

        repStripElement.appendChild(card);
    });

    selectRep(0);
}

function renderResults() {

    renderClassificationReport();

    const reps = latestAnalyzedReps;
    const exercise = getSelectedExercise();
    const liveSummarySuffix =
        analyzerWorkspace?.dataset.inputMode === "camera" &&
        Number.isFinite(lastLiveWorkoutDuration)
            ? ` Live camera session · ${formatDuration(lastLiveWorkoutDuration)}.`
            : "";

    if (exercise === "plank" && lastPlankSummary) {
        setText(scoreVerdictElement, lastPlankSummary.validSeconds > 0 ? "Hold tracked" : "No valid hold");
        setText(scoreSummaryElement, `Valid alignment time: ${formatDuration(lastPlankSummary.validSeconds)}. Best uninterrupted hold: ${formatDuration(lastPlankSummary.bestSeconds)}.${liveSummarySuffix}`);
        return;
    }

    if (!reps.length) {
        setText(scoreVerdictElement, "No complete reps detected");
        const guide = ({
            "bicep-curl": "Keep your shoulder, elbow and wrist visible and complete a curl cycle.",
            "push-up": "Use a side view, keep your full body visible and complete a controlled down-and-up cycle.",
            lunge: "Keep both legs visible and complete the return to standing.",
            deadlift: "Use a side view and complete a hinge, lockout and controlled return.",
            "shoulder-press": "Keep your shoulders, elbows and wrists visible through a full press and return.",
            squat: "Try a side view with your full body in frame and complete a full squat cycle."
        })[exercise] || "Keep the required joints visible and complete a full movement cycle.";
        setText(scoreSummaryElement, `We couldn't find a complete ${EXERCISE_NAMES[exercise]?.toLowerCase() || "movement"}. ${guide}${liveSummarySuffix}`);
        return;
    }

    if (exercise === "deadlift") {
        delete analyzerWorkspace.dataset.tier;
        setText(scoreVerdictElement, "Not scored");
        setText(scoreSummaryElement, `${reps.length} ${reps.length === 1 ? "rep" : "reps"} analyzed. No calibrated Deadlift form score is available; the measurements are 2D movement estimates.${liveSummarySuffix}`);
        renderInsights();
        renderRepBreakdown(reps);
        animateMetricValues();
        return;
    }

    const score = parseFloat(formScoreElement?.textContent);
    const hasScore = Number.isFinite(score);

    analyzerWorkspace.dataset.tier = hasScore ? tierOf(score) : "mid";

    setText(scoreVerdictElement, hasScore ? verdictOf(score) : "Analysis complete");

    const { fixes, goods } = renderInsights();

    const repWord = reps.length === 1 ? "rep" : "reps";

    if (fixes.length) {
        setText(
            scoreSummaryElement,
            `${reps.length} ${repWord} analyzed. ${fixes.length} ${fixes.length === 1 ? "thing" : "things"} to refine.${liveSummarySuffix}`
        );
    } else if (goods.length) {
        setText(scoreSummaryElement, `${reps.length} ${repWord} analyzed. No corrections needed.${liveSummarySuffix}`);
    } else {
        setText(scoreSummaryElement, `${reps.length} ${repWord} analyzed.${liveSummarySuffix}`);
    }

    renderRepBreakdown(reps);

    animateMetricValues();
}


// ---------- MediaPipe: fresh landmarker for every new video ----------
//
// The first video uses the landmarker created at page load.
// Every later video gets a new one, so stale timestamps / state from
// the previous video can't break pose detection.

async function prepareLandmarkerForNewVideo(isCurrent = () => true) {
    try {
        updateAnalysisStatus("loading");

        if (landmarkerHasBeenUsed) {
            // A VIDEO-mode landmarker retains temporal state. Replaced videos
            // restart at timestamp zero, so give each upload a fresh instance.
            disposePoseLandmarker();
            resetPoseProcessingTimestamp();
        }
        landmarkerHasBeenUsed = true;

        await initializePoseLandmarker();

        return isCurrent();

    } catch (error) {

        if (isCurrent()) {
            console.error("Could not initialize the pose landmarker for this video:", error);
            updateAnalysisStatus("error");
        }

        return false;
    }
}


// ---------- upload interactions ----------

// Lets the same file be chosen twice in a row (Replace).
videoInput.addEventListener("click", () => {
    videoInput.value = "";
});

// Runs right after the original change handler above.
videoInput.addEventListener("change", (event) => {

    const file = event.target.files?.[0];

    if (!file) return;

    hideDropError();
    resetResultsUI();

    setText(fileNameElement, file.name);
    setText(fileMetaElement, formatSize(file.size));

    setWorkspaceState("analyzing");

    scrollWorkspaceIntoView();
});

video.addEventListener("loadedmetadata", () => {

    if (!fileMetaElement || !Number.isFinite(video.duration)) return;

    const file = videoInput.files?.[0];

    fileMetaElement.textContent = [
        formatDuration(video.duration),
        `${video.videoWidth}×${video.videoHeight}`,
        file ? formatSize(file.size) : ""
    ].filter(Boolean).join(" · ");
});

// Unreadable / unsupported file.
video.addEventListener("error", () => {
    if (video.getAttribute("src")) {
        updateAnalysisStatus("error");
    }
});

// Progress follows playback, because analysis runs live while the video plays.
video.addEventListener("timeupdate", () => {

    if (analyzerWorkspace?.dataset.state !== "analyzing" || !video.duration) {
        return;
    }

    const percent = Math.min(100, Math.round((video.currentTime / video.duration) * 100));

    progressElement?.style.setProperty("--progress", String(percent));

    if (analysisStatusElement?.textContent.startsWith("Processing")) {
        analysisStatusElement.textContent = `Processing movement · ${percent}%`;
    }
});

// Keep the skeleton canvas aligned whenever the stage changes size.
if (videoStageElement && "ResizeObserver" in window) {
    const videoLayoutObserver = new ResizeObserver(() => syncCanvasToVideo());
    videoLayoutObserver.observe(videoStageElement);
    videoLayoutObserver.observe(video);
}
video.addEventListener("loadeddata", syncCanvasToVideo);
video.addEventListener("playing", syncCanvasToVideo);


// ---------- dropzone: click, keyboard, wrong file type ----------

if (uploadArea) {

    uploadArea.addEventListener("click", () => videoInput.click());

    uploadArea.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            videoInput.click();
        }
    });

    uploadArea.addEventListener("drop", (event) => {

        const file = event.dataTransfer?.files?.[0];

        if (file && !file.type.startsWith("video/")) {
            showDropError("That file isn't a video. Please choose an MP4 or WebM file.");
        } else {
            hideDropError();
        }
    });
}


// ---------- file bar + result actions ----------

function clearVideo() {

    videoLoadGeneration += 1;
    cameraRequestId += 1;
    cameraStarting = false;
    stopVideoProcessingLoop();
    liveWorkoutActive = false;
    stopLiveTimers();
    stopLiveCameraTracks({ detach: true });

    setIsProcessingVideo(false);

    video.pause();
    video.onloadedmetadata = null;
    video.controls = true;
    if (startCameraButton) startCameraButton.disabled = false;
    if (cameraFacingSelect) cameraFacingSelect.disabled = false;

    resetAnalysisState();
    resetSmoothing();

    if (currentVideoURL) {
        URL.revokeObjectURL(currentVideoURL);
        currentVideoURL = null;
    }

    video.removeAttribute("src");
    video.load();

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    videoInput.value = "";

    resetResultsUI();
    hideDropError();

    cameraStartupStatus = "Stopped";

    setWorkspaceState("idle");

    updateAnalysisStatus("idle");

    refreshLiveCameraButtons();
}


function stopLiveTimers() {
    if (liveTimerInterval) {
        clearInterval(liveTimerInterval);
        liveTimerInterval = null;
    }

    if (liveDetectionInterval) {
        clearInterval(liveDetectionInterval);
        liveDetectionInterval = null;
    }
}


function stopLiveCameraTracks({ detach = false } = {}) {
    const stream = liveCameraStream;
    liveCameraStream = null;

    if (stream) {
        stream.getTracks().forEach((track) => track.stop());
    }

    if (detach) {
        video.pause();
        video.srcObject = null;
        video.classList.remove("is-live-camera");
        if (canvas.width && canvas.height) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
    }

    if (detach || stream) cameraStartupStatus = "Stopped";

    refreshLiveCameraButtons();
    updateCameraDiagnostics();
}


function refreshLiveCameraButtons() {
    const hasCamera = Boolean(liveCameraStream);
    const finished = analyzerWorkspace?.dataset.state === "results" ||
        analyzerWorkspace?.dataset.state === "error";

    if (startCameraButton) startCameraButton.hidden = hasCamera;
    if (startWorkoutButton) startWorkoutButton.hidden = !hasCamera || liveWorkoutActive || finished;
    if (stopWorkoutButton) stopWorkoutButton.hidden = !hasCamera || !liveWorkoutActive;
    if (stopCameraButton) stopCameraButton.hidden = !hasCamera || liveWorkoutActive;
    if (cameraFacingSelect) cameraFacingSelect.disabled = liveWorkoutActive;
}


function showLiveCameraError(message) {
    if (liveCameraError) {
        liveCameraError.textContent = message;
        liveCameraError.hidden = false;
    }
}


function hideLiveCameraError() {
    if (liveCameraError) liveCameraError.hidden = true;
}


function setCameraDiagnostic(element, value) {
    if (element) element.textContent = String(value);
}


function setLiveTrackingStatus(value) {
    setText(liveTrackingStatusElement, value);
    setCameraDiagnostic(cameraDiagnosticElements.tracking, value);
}


function cameraPolicyStatus() {
    const policy = document.permissionsPolicy || document.featurePolicy;
    if (!policy || typeof policy.allowsFeature !== "function") return "Not supported by this browser";
    try {
        return policy.allowsFeature("camera") ? "Allowed for this page" : "Blocked for this page";
    } catch {
        return "Could not read page policy";
    }
}


function cameraErrorDetail(error) {
    if (!error) return "None";
    const name = error.name || "UnknownError";
    const message = error.message?.trim() || "No browser message provided";
    const constraint = error.constraint ? ` · constraint: ${error.constraint}` : "";
    return `${name}: ${message}${constraint}`;
}


function updateCameraDiagnostics() {
    const tracks = liveCameraStream?.getVideoTracks?.() || [];
    const liveTrack = tracks.some((track) => track.readyState === "live");
    const hasDimensions = video.videoWidth > 0 && video.videoHeight > 0;
    const selectedOption = cameraFacingSelect?.selectedOptions?.[0];

    setCameraDiagnostic(cameraDiagnosticElements.origin, window.location.origin);
    setCameraDiagnostic(cameraDiagnosticElements.secure, window.isSecureContext ? "Yes" : "No");
    setCameraDiagnostic(
        cameraDiagnosticElements.api,
        typeof navigator.mediaDevices?.getUserMedia === "function" ? "Available" : "Unavailable"
    );
    setCameraDiagnostic(cameraDiagnosticElements.policy, cameraPolicyStatus());
    setCameraDiagnostic(cameraDiagnosticElements.permission, cameraPermissionState);
    setCameraDiagnostic(cameraDiagnosticElements.count, cameraDeviceCount);
    setCameraDiagnostic(cameraDiagnosticElements.selected, selectedOption?.textContent?.trim() || "Automatic");
    setCameraDiagnostic(
        cameraDiagnosticElements.stream,
        liveTrack ? "Connected" : cameraStartupStatus
    );
    setCameraDiagnostic(
        cameraDiagnosticElements.playback,
        video.srcObject && !video.paused && !video.ended ? "Playing" : cameraStartupStatus
    );
    setCameraDiagnostic(
        cameraDiagnosticElements.dimensions,
        hasDimensions ? `${video.videoWidth} × ${video.videoHeight}` : "No usable frame yet"
    );
    setCameraDiagnostic(
        cameraDiagnosticElements.model,
        getPoseLandmarkerReady() ? "Loaded" : "Not loaded"
    );
    setCameraDiagnostic(
        cameraDiagnosticElements.tracking,
        liveTrackingStatusElement?.textContent?.trim() || "Waiting"
    );
    setCameraDiagnostic(cameraDiagnosticElements.error, cameraErrorDetail(cameraLastError));
}


async function checkCameraPermissionState() {
    if (!navigator.permissions?.query) {
        cameraPermissionState = "Permission status API unavailable";
        updateCameraDiagnostics();
        return;
    }

    const revision = ++cameraPermissionRevision;
    try {
        const permission = await navigator.permissions.query({ name: "camera" });
        if (revision === cameraPermissionRevision && cameraPermissionState !== "granted") {
            cameraPermissionState = permission.state;
        }
        permission.addEventListener("change", () => {
            cameraPermissionState = permission.state;
            updateCameraDiagnostics();
        });
    } catch {
        if (revision === cameraPermissionRevision) cameraPermissionState = "Permission status unavailable";
    }
    updateCameraDiagnostics();
}


async function populateCameraSelector(activeStream) {
    if (!cameraFacingSelect || !navigator.mediaDevices?.enumerateDevices) return;

    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const cameras = devices.filter((device) => device.kind === "videoinput");
        cameraDeviceCount = String(cameras.length);
        const selectableCameras = cameras.filter((device) => device.deviceId);
        if (selectableCameras.length === 0) {
            updateCameraDiagnostics();
            return;
        }

        const previousValue = cameraFacingSelect.value;
        const previousDeviceId = previousValue.startsWith("device:")
            ? previousValue.slice("device:".length)
            : "";
        const activeDeviceId = activeStream?.getVideoTracks?.()[0]?.getSettings?.().deviceId || "";
        cameraFacingSelect.replaceChildren(...selectableCameras.map((device, index) => {
            const option = document.createElement("option");
            option.value = `device:${device.deviceId}`;
            option.textContent = `Camera ${index + 1}`;
            return option;
        }));

        const preferredId = selectableCameras.some((device) => device.deviceId === previousDeviceId)
            ? previousDeviceId
            : activeDeviceId;
        const selected = [...cameraFacingSelect.options].find((option) =>
            option.value === `device:${preferredId}`
        ) || cameraFacingSelect.options[0];
        if (selected) cameraFacingSelect.value = selected.value;
    } catch {
        cameraDeviceCount = "Could not enumerate cameras";
    }
    updateCameraDiagnostics();
}


function requestedCameraConstraints() {
    const selection = cameraFacingSelect?.value || "user";
    const videoConstraints = {
        width: { ideal: 1280 },
        height: { ideal: 720 }
    };
    if (selection.startsWith("device:")) {
        videoConstraints.deviceId = { exact: selection.slice("device:".length) };
    } else {
        videoConstraints.facingMode = { ideal: selection };
    }
    return { audio: false, video: videoConstraints };
}


function waitForUsableCameraFrame(stream, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        let timeout;
        const events = ["loadedmetadata", "loadeddata", "playing", "resize"];
        const cleanup = () => {
            window.clearTimeout(timeout);
            events.forEach((eventName) => video.removeEventListener(eventName, check));
            video.removeEventListener("error", failFromVideo);
        };
        const fail = (error) => {
            cleanup();
            reject(error);
        };
        const check = () => {
            if (video.srcObject !== stream || !stream.active) {
                fail(new DOMException("The camera stream ended during startup.", "AbortError"));
                return;
            }
            if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2 &&
                !video.paused && !video.ended) {
                cleanup();
                resolve();
            }
        };
        const failFromVideo = () => {
            const mediaError = video.error;
            fail(new Error(mediaError
                ? `The video element failed with media error ${mediaError.code}.`
                : "The browser could not render a camera frame."));
        };

        events.forEach((eventName) => video.addEventListener(eventName, check));
        video.addEventListener("error", failFromVideo, { once: true });
        timeout = window.setTimeout(() => {
            const error = new Error("Timed out waiting for a live camera frame with usable dimensions.");
            error.name = "TimeoutError";
            fail(error);
        }, timeoutMs);
        check();
    });
}


function cameraErrorText(error) {
    const name = error?.name || "UnknownError";
    const message = error?.message?.trim();
    const detail = message ? ` Browser detail: ${message}` : "";
    switch (name) {
        case "NotAllowedError":
        case "PermissionDeniedError":
            return `The browser blocked camera access. Check the page camera policy and Windows/browser permission. (${name}).${detail}`;
        case "NotFoundError":
        case "DevicesNotFoundError":
            return `No camera device was found. (${name}).${detail}`;
        case "NotReadableError":
        case "TrackStartError":
            return `The camera could not be opened. It may be in use by another app. (${name}).${detail}`;
        case "OverconstrainedError":
            return `The selected camera does not support the requested settings. Try another camera. (${name}${error.constraint ? `: ${error.constraint}` : ""}).${detail}`;
        case "AbortError":
            return `Camera startup was interrupted. (${name}).${detail}`;
        case "SecurityError":
            return `The browser security policy blocked camera access. Open the app on localhost or HTTPS. (${name}).${detail}`;
        case "TypeError":
            return `The browser rejected the camera API request or its constraints. (${name}).${detail}`;
        default:
            return `Camera startup failed. (${name}).${detail}`;
    }
}


function cameraPreviewErrorText(error) {
    const name = error?.name || "UnknownError";
    const message = error?.message?.trim();
    return `The camera stream opened, but preview startup failed (${name})${message ? `: ${message}` : ""}.`;
}


function setInputMode(mode) {
    if (mode !== "upload" && mode !== "camera") return;
    if (analyzerWorkspace?.dataset.inputMode === mode) return;

    // Clear the previous source so a stream never survives leaving camera mode.
    clearVideo();
    analyzerWorkspace.dataset.inputMode = mode;
    video.controls = mode === "upload";
    video.muted = mode === "camera";
    video.autoplay = mode === "camera";
    applyWorkspaceCopy("idle");

    modeButtons.forEach((button) => {
        const selected = button.dataset.inputModeButton === mode;
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
    });

    setWorkspaceState("idle");
    updateAnalysisStatus("idle");
    refreshLiveCameraButtons();
}


function updateLiveTimer() {
    if (!liveWorkoutStartedAt) return;
    const seconds = (performance.now() - liveWorkoutStartedAt) / 1000;
    setText(liveWorkoutTimerElement, formatDuration(seconds));
}


function liveLandmarkConfidence(landmarks, indices) {
    const points = indices.map((index) => landmarks?.[index]);
    if (points.some((point) => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
        return 0;
    }

    const confidence = Math.min(...points.map((point) => Number(point.visibility ?? point.presence ?? 1)));
    return Number.isFinite(confidence) ? confidence : 0;
}


function handleLivePose(event) {
    if (!liveWorkoutActive) return;

    const frame = event.detail?.frame;
    if (!event.detail?.found || !frame?.landmarks) {
        if (automaticDetectionEnabled) {
            setLiveTrackingStatus("Not in frame");
            setText(liveJointAngleElement, "—");
            setText(liveExerciseNameElement, "Auto-detect");
            setText(liveCoachingCueElement, "Tracking is unclear. Keep your full body, including shoulders, hips, knees and ankles, in view.");
            return;
        }
        const isPlank = getSelectedExercise() === "plank";
        setLiveTrackingStatus(isPlank ? "Tracking lost" : "Not in frame");
        setText(liveJointAngleElement, "—");
        setText(
            liveCoachingCueElement,
            isPlank
                ? "Tracking lost. The hold timer is paused until your shoulder, hip and ankle are visible again."
                : getSelectedExercise() === "bicep-curl"
                ? "Tracking is unclear. Keep your shoulder, elbow and wrist visible."
                : "Tracking is unclear. Keep your whole body, including your feet, in frame."
        );
        return;
    }

    const landmarks = frame.landmarks;
    if (automaticDetectionEnabled) {
        const visibleBody = liveLandmarkConfidence(landmarks, [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]);
        const candidate = lastClassificationResult?.status === "candidate-needs-confirmation"
            ? lastClassificationResult.predictedExercise : null;
        const candidateName = candidate ? EXERCISE_NAMES[candidate] || "movement" : null;
        setLiveTrackingStatus(visibleBody >= 0.45 ? (candidateName ? "Review at finish" : "Collecting movement") : "Improve visibility");
        setText(liveAngleLabelElement, "Pose tracking");
        setText(liveJointAngleElement, "—");
        setText(liveExerciseNameElement, candidateName ? `Possible: ${candidateName}` : "Auto-detect");
        setText(liveCoachingCueElement, visibleBody < 0.45
            ? "Some body landmarks are unclear. Step back and keep your full body visible."
            : candidateName
                ? `Possible ${candidateName} pattern. Keep moving; recognition is experimental and will need your confirmation when you stop.`
                : "Collecting movement over time. Continue through several repetitions or hold your position; no exercise is selected yet.");
        return;
    }

    const expanded = EXPANDED_EXERCISES[getSelectedExercise()];
    if (expanded) {
        const assessment = expanded.assess(frame);
        const isPlank = expanded.mode === "hold";
        setLiveTrackingStatus(assessment.valid ? (isPlank && assessment.aligned ? "Aligned" : "Tracking") : "Adjust position");
        setText(liveAngleLabelElement, isPlank ? "Body alignment" : ({
            "push-up": "Elbow angle", lunge: "Knee angle", deadlift: "Hip angle", "shoulder-press": "Elbow angle"
        })[getSelectedExercise()]);
        setText(liveJointAngleElement, isPlank
            ? (assessment.valid ? "Aligned" : "Adjust")
            : Number.isFinite(assessment.angle) ? `${Math.round(assessment.angle)}°` : "—");
        setText(liveExerciseNameElement, EXERCISE_NAMES[getSelectedExercise()]);
        setText(liveCoachingCueElement, assessment.feedback);
        if (liveRepLabelElement) liveRepLabelElement.textContent = isPlank ? "Valid hold" : "Repetitions";
        if (liveBestHoldMetric) liveBestHoldMetric.hidden = !isPlank;
        return;
    }
    const isCurl = getSelectedExercise() === "bicep-curl";
    const sides = isCurl
        ? [
            { angle: frame.angles?.leftElbow, score: liveLandmarkConfidence(landmarks, [11, 13, 15]) },
            { angle: frame.angles?.rightElbow, score: liveLandmarkConfidence(landmarks, [12, 14, 16]) }
        ]
        : [
            { angle: frame.angles?.leftKnee, score: liveLandmarkConfidence(landmarks, [11, 23, 25, 27]) },
            { angle: frame.angles?.rightKnee, score: liveLandmarkConfidence(landmarks, [12, 24, 26, 28]) }
        ];
    const best = sides.filter((side) => Number.isFinite(side.angle))
        .sort((a, b) => b.score - a.score)[0];
    const confidence = best?.score ?? 0;

    if (confidence < 0.45) {
        setLiveTrackingStatus("Adjust position");
        setText(liveJointAngleElement, "—");
        setText(
            liveCoachingCueElement,
            isCurl
                ? "Tracking is unclear. Keep both arms visible and improve the lighting."
                : "Tracking is unclear. Step back so your full body is visible."
        );
        return;
    }

    setLiveTrackingStatus(`${Math.round(confidence * 100)}%`);
    setText(liveAngleLabelElement, isCurl ? "Elbow angle" : "Knee angle");
    setText(liveJointAngleElement, best ? `${Math.round(best.angle)}°` : "—");
    setText(liveExerciseNameElement, isCurl ? "Bicep Curl" : "Squat");
    if (liveCoachingCueElement?.textContent.startsWith("Tracking is unclear")) {
        liveCoachingCueElement.textContent = "Tracking looks steady. Move at a controlled pace.";
    }
}


function detectLiveRepetitions() {
    if (!liveWorkoutActive) return;
    const frames = getPoseHistory();
    if (frames.length < 6 || frames.length - lastLiveDetectionFrame < 8) return;

    lastLiveDetectionFrame = frames.length;

    try {
        if (automaticDetectionEnabled) {
            const result = classifyExerciseSequence(frames);
            lastClassificationResult = result;
            if (result.status === "candidate-needs-confirmation") {
                const candidateName = EXERCISE_NAMES[result.predictedExercise] || "movement";
                setText(liveExerciseNameElement, `Possible: ${candidateName}`);
                setText(liveCoachingCueElement, `Possible ${candidateName} pattern. Keep moving; recognition is experimental and will need your confirmation when you stop.`);
                setLiveTrackingStatus("Review at finish");
            } else {
                setText(liveExerciseNameElement, "Auto-detect");
                setText(liveCoachingCueElement, result.reason || "Gathering pose frames before suggesting an exercise.");
                setLiveTrackingStatus(result.status === "insufficient-body-visibility" || result.status === "poor-quality-video" ? "Improve visibility" : "Collecting movement");
            }
            return;
        }
        const exercise = getSelectedExercise();
        const expanded = EXPANDED_EXERCISES[exercise];
        if (expanded?.mode === "hold") {
            const sessionDuration = liveWorkoutStartedAt ? Math.max(0, (performance.now() - liveWorkoutStartedAt) / 1000) : 0;
            const summary = expanded.summarize(frames, { sessionDuration });
            lastPlankSummary = summary;
            if (liveRepLabelElement) liveRepLabelElement.textContent = "Valid hold";
            if (liveBestHoldMetric) liveBestHoldMetric.hidden = false;
            setText(liveRepCountElement, formatDuration(summary.validSeconds));
            setText(liveBestHoldElement, formatDuration(summary.bestSeconds));
            setText(liveAngleLabelElement, "Body alignment");
            setText(liveJointAngleElement, summary.status === "tracking-lost" ? "Tracking lost"
                : summary.status === "position-adjustment" ? "Adjust" : "Aligned");
            setText(liveCoachingCueElement, summary.assessment?.feedback || "Move into a side plank position and keep your body joints visible.");
            setLiveTrackingStatus(summary.status === "tracking-lost" ? "Tracking lost"
                : summary.status === "position-adjustment" ? "Adjust position" : "Valid hold");
            return;
        }
        if (expanded?.mode === "reps") {
            const reps = expanded.detect(frames);
            const detectedCount = reps.length;
            setText(liveRepCountElement, String(detectedCount));
            setText(repCountElement, String(detectedCount));
            if (detectedCount > lastLiveRepCount) {
                lastLiveRepCount = detectedCount;
                const latest = reps[detectedCount - 1];
                setText(liveCoachingCueElement, latest.feedback?.[0] || "Complete the full movement before the next repetition.");
            }
            return;
        }
        let reps = [];
        if (getSelectedExercise() === "bicep-curl") {
            const view = checkBicepCurlViewQuality(frames);
            if (view.valid) reps = detectBicepCurlReps(frames, view.side);
        } else {
            reps = detectSquatReps(frames);
        }

        const detectedCount = Array.isArray(reps) ? reps.length : 0;
        if (detectedCount > lastLiveRepCount) {
            lastLiveRepCount = detectedCount;
            setText(liveRepCountElement, String(detectedCount));
            setText(repCountElement, String(detectedCount));

            const completedRep = reps[detectedCount - 1];
            const analyzedRep = getSelectedExercise() === "bicep-curl"
                ? analyzeBicepCurlRep(completedRep, frames)
                : analyzeRep(completedRep, frames);
            const feedback = Array.isArray(analyzedRep?.feedback)
                ? analyzedRep.feedback.find((item) => typeof item === "string" && item.trim())
                : null;

            setText(
                liveCoachingCueElement,
                feedback || "Repetition complete. Keep your next movement controlled."
            );
        }
    } catch (error) {
        console.warn("Live repetition update failed:", error);
    }
}


function stopLiveWorkout() {
    if (!liveWorkoutActive) return;

    lastLiveWorkoutDuration = liveWorkoutStartedAt
        ? Math.max(0, (performance.now() - liveWorkoutStartedAt) / 1000)
        : 0;
    liveWorkoutActive = false;
    liveWorkoutStartGate.reset();
    stopVideoProcessingLoop();
    stopLiveTimers();
    updateLiveTimer();
    setLiveWorkoutStartedAt(null);
    setIsProcessingVideo(false);
    video.pause();
    stopLiveCameraTracks({ detach: false });
    setText(analysisStatusElement, "Workout ended · reviewing your movement");
    setWorkspaceState("analyzing");
    finishCurrentAnalysis();
    refreshLiveCameraButtons();
}


async function startCamera() {
    if (analyzerWorkspace?.dataset.inputMode !== "camera" || liveWorkoutActive || cameraStarting) return;
    hideLiveCameraError();

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        const error = new Error(!window.isSecureContext
            ? `Camera access is unavailable on the insecure origin ${window.location.origin}. Use localhost or HTTPS.`
            : "navigator.mediaDevices.getUserMedia is unavailable in this browser context.");
        error.name = !window.isSecureContext ? "SecurityError" : "TypeError";
        cameraLastError = error;
        cameraStartupStatus = "Camera API unavailable";
        showLiveCameraError(cameraErrorText(error));
        updateCameraDiagnostics();
        return;
    }

    if (cameraPolicyStatus() === "Blocked for this page") {
        const error = new DOMException(
            "The document Permissions-Policy disables camera access for this page.",
            "NotAllowedError"
        );
        cameraLastError = error;
        cameraStartupStatus = "Blocked by page camera policy";
        showLiveCameraError(cameraErrorText(error));
        updateCameraDiagnostics();
        return;
    }

    if (["results", "error", "analyzing"].includes(analyzerWorkspace.dataset.state) ||
        Number.isFinite(lastLiveWorkoutDuration)) {
        resetResultsUI();
        setWorkspaceState("idle");
        updateAnalysisStatus("idle");
    }

    cameraStarting = true;
    if (startCameraButton) startCameraButton.disabled = true;
    if (cameraFacingSelect) cameraFacingSelect.disabled = true;
    stopLiveCameraTracks({ detach: true });
    cameraStartupStatus = "Requesting camera";
    cameraLastError = null;
    updateCameraDiagnostics();
    setText(analysisStatusElement, "Requesting camera access…");

    const requestId = ++cameraRequestId;
    let stream = null;
    let startupStage = "permission";
    try {
        let acquiredStream;
        try {
            acquiredStream = await navigator.mediaDevices.getUserMedia(requestedCameraConstraints());
        } catch (error) {
            const selectedDevice = cameraFacingSelect?.value?.startsWith("device:");
            if (error?.name !== "OverconstrainedError" && !(error?.name === "NotFoundError" && selectedDevice)) {
                throw error;
            }
            // A disconnected or unsupported selected camera should fall back once to
            // the browser's default camera. Never retry permission/device-busy errors.
            acquiredStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        }

        if (requestId !== cameraRequestId || analyzerWorkspace?.dataset.inputMode !== "camera") {
            acquiredStream.getTracks().forEach((track) => track.stop());
            return;
        }

        stream = acquiredStream;
        startupStage = "preview";
        cameraPermissionRevision += 1;
        cameraPermissionState = "granted";
        cameraStartupStatus = "Camera stream connected";

        liveCameraStream = stream;
        stream.getVideoTracks().forEach((track) => {
            track.addEventListener("ended", () => {
                if (liveCameraStream !== stream) return;
                if (liveWorkoutActive) {
                    setText(liveCoachingCueElement, "The camera disconnected. Reviewing the movement captured so far.");
                    stopLiveWorkout();
                } else {
                    stopLiveCameraTracks({ detach: true });
                    showLiveCameraError("The camera disconnected. Reconnect it and start the camera again.");
                }
            }, { once: true });
        });
        video.pause();
        video.onloadedmetadata = null;
        video.removeAttribute("src");
        video.srcObject = stream;
        video.controls = false;
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.classList.add("is-live-camera");

        updateCameraDiagnostics();

        // Start playback immediately after attaching the stream, then wait for a
        // decoded frame with dimensions before declaring the camera ready.
        await Promise.all([waitForUsableCameraFrame(stream), video.play()]);
        if (video.srcObject !== stream || !stream.active || video.videoWidth < 1 ||
            video.videoHeight < 1 || video.paused || video.ended) {
            throw new Error("The camera stream did not produce a playing video frame.");
        }

        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        syncCanvasToVideo();
        cameraStartupStatus = "Preview ready";
        cameraLastError = null;
        setText(analysisStatusElement, "Camera ready · preview only");
        setLiveTrackingStatus("Waiting");
        setText(liveCoachingCueElement, "Position yourself in view, then start your workout.");
        await populateCameraSelector(stream);
        updateCameraDiagnostics();
        refreshLiveCameraButtons();
    } catch (error) {
        if (requestId !== cameraRequestId) return;
        stream?.getTracks().forEach((track) => track.stop());
        if (liveCameraStream === stream) liveCameraStream = null;
        video.pause();
        video.srcObject = null;
        video.classList.remove("is-live-camera");
        cameraStartupStatus = startupStage === "permission" ? "Camera request failed" : "Preview failed";
        cameraLastError = error;
        showLiveCameraError(
            startupStage === "permission"
                ? cameraErrorText(error)
                : cameraPreviewErrorText(error)
        );
        setText(analysisStatusElement, "Camera unavailable");
        updateCameraDiagnostics();
        refreshLiveCameraButtons();
    } finally {
        if (requestId === cameraRequestId) {
            cameraStarting = false;
            if (startCameraButton) startCameraButton.disabled = false;
            if (cameraFacingSelect) cameraFacingSelect.disabled = liveWorkoutActive;
            updateCameraDiagnostics();
        }
    }
}


async function startLiveWorkout() {
    if (!liveCameraStream || liveWorkoutActive) return;
    return liveWorkoutStartGate.run(async () => {
    const startGeneration = liveWorkoutStartGeneration;
    if (startWorkoutButton) startWorkoutButton.disabled = true;
    hideLiveCameraError();

    if (!automaticDetectionEnabled && !manualExerciseExplicitlySelected) {
        showLiveCameraError("Choose an exercise in the manual exercise list, or switch to automatic detection first.");
        if (startWorkoutButton) startWorkoutButton.disabled = false;
        return false;
    }

    if (!getPoseLandmarkerReady()) {
        showLiveCameraError("The pose model is not ready. Check your internet connection, refresh the page, and try again.");
        if (startWorkoutButton) startWorkoutButton.disabled = false;
        return false;
    }

    resetAnalysisState();
    resetSmoothing();
    resetResultsUI();
    setText(liveExerciseNameElement, automaticDetectionEnabled
        ? "Auto-detect" : (EXERCISE_NAMES[getSelectedExercise()] || "Workout"));

    try {
        if (video.paused) await video.play();
        setText(analysisStatusElement, "Preparing pose tracking");
        const prepared = await prepareLandmarkerForNewVideo();
        if (startGeneration !== liveWorkoutStartGeneration) {
            if (startWorkoutButton) startWorkoutButton.disabled = false;
            return false;
        }
        if (!prepared) {
            showLiveCameraError("The pose model could not start. Refresh the page and try again.");
            setText(analysisStatusElement, "Pose model unavailable");
            if (startWorkoutButton) startWorkoutButton.disabled = false;
            return false;
        }

        liveWorkoutStartedAt = performance.now();
        setLiveWorkoutStartedAt(liveWorkoutStartedAt);
        setLastLiveTimestamp(-1);
        lastLiveDetectionFrame = 0;
        lastLiveRepCount = 0;
        liveWorkoutActive = true;
        setWorkspaceState("analyzing");
        setIsProcessingVideo(true);
        updateAnalysisStatus("processing");
        refreshLiveCameraButtons();
        updateLiveTimer();
        liveTimerInterval = window.setInterval(updateLiveTimer, 250);
        liveDetectionInterval = window.setInterval(detectLiveRepetitions, 500);
        startVideoProcessingLoop();
        return true;
    } catch (error) {
        console.error("Could not start live workout:", error);
        liveWorkoutActive = false;
        setIsProcessingVideo(false);
        showLiveCameraError("Live analysis could not start. Check that the camera is still connected, then retry.");
        setText(analysisStatusElement, "Analysis could not start");
        refreshLiveCameraButtons();
        if (startWorkoutButton) startWorkoutButton.disabled = false;
        return false;
    }
    });
}


modeButtons.forEach((button) => {
    button.addEventListener("click", () => setInputMode(button.dataset.inputModeButton));
});

startCameraButton?.addEventListener("click", startCamera);
startWorkoutButton?.addEventListener("click", startLiveWorkout);
stopWorkoutButton?.addEventListener("click", stopLiveWorkout);
stopCameraButton?.addEventListener("click", clearVideo);
video.addEventListener("formfit:pose", handleLivePose);

cameraFacingSelect?.addEventListener("change", () => {
    if (liveCameraStream && !liveWorkoutActive) startCamera();
});

video.addEventListener("loadedmetadata", () => {
    if (analyzerWorkspace?.dataset.inputMode === "camera" && video.srcObject) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        syncCanvasToVideo();
    }
    updateCameraDiagnostics();
});

video.addEventListener("loadeddata", updateCameraDiagnostics);
video.addEventListener("playing", updateCameraDiagnostics);
video.addEventListener("pause", updateCameraDiagnostics);
video.addEventListener("ended", updateCameraDiagnostics);
video.addEventListener("error", updateCameraDiagnostics);

updateCameraDiagnostics();
void checkCameraPermissionState();

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) return;
    if (cameraStarting) {
        cameraRequestId += 1;
        cameraStarting = false;
        if (startCameraButton) startCameraButton.disabled = false;
        if (cameraFacingSelect) cameraFacingSelect.disabled = false;
    }
    if (!liveCameraStream) return;
    if (liveWorkoutActive) stopLiveWorkout();
    stopLiveCameraTracks({ detach: true });
    cameraStartupStatus = "Stopped while page was hidden";
    updateCameraDiagnostics();
});

window.addEventListener("pagehide", (event) => {
    cameraRequestId += 1;
    liveWorkoutStartGeneration += 1;
    cameraStarting = false;
    liveWorkoutActive = false;
    liveWorkoutStartGate.reset();
    if (startWorkoutButton) startWorkoutButton.disabled = false;
    stopVideoProcessingLoop();
    stopLiveTimers();
    stopLiveCameraTracks({ detach: true });
    if (!event.persisted) disposePoseLandmarker();
});

replaceVideoButton?.addEventListener("click", () => videoInput.click());
analyzeAnotherButton?.addEventListener("click", () => {
    if (analyzerWorkspace?.dataset.inputMode === "camera") {
        setInputMode("upload");
    }
    videoInput.click();
});
retryVideoButton?.addEventListener("click", () => videoInput.click());
removeVideoButton?.addEventListener("click", clearVideo);


// ---------- auto-scroll when an exercise is chosen ----------

exerciseCards.forEach((card) => {
    card.addEventListener("click", () => {
        if (card.dataset.exercise) {
            scrollWorkspaceIntoView();
        }
    });
});


// ============================================================
// SAVE WORKOUT (REST API)
// ============================================================

const saveWorkoutButton = document.getElementById("saveWorkoutBtn");
const saveStatusElement = document.getElementById("saveStatus");

const SAVE_STATUS_DEFAULT =
    "After each analysis, press Save workout to add this session to History.";
let workoutSaveIdempotencyKey = null;

function resetSaveButton() {
    workoutSaveGate.reset();
    workoutSaveIdempotencyKey = null;
    if (saveWorkoutButton) {
        saveWorkoutButton.disabled = false;
        saveWorkoutButton.textContent = "Save workout";
    }
    setText(saveStatusElement, SAVE_STATUS_DEFAULT);
}

saveWorkoutButton?.addEventListener("click", async () => {
    await workoutSaveGate.run(async () => {

    const reps = latestAnalyzedReps;
    const exercise = getSelectedExercise();
    const isPlank = exercise === "plank";
    const holdSeconds = isPlank ? Number(lastPlankSummary?.validSeconds || 0) : 0;

    if ((!reps.length && !isPlank) || (isPlank && holdSeconds <= 0)) {
        setText(saveStatusElement, "There is nothing to save yet.");
        return false;
    }

    const summary = {
        formScore: averageOf(reps, "formScore"),
        repCount: isPlank ? 0 : reps.length,
        rangeOfMotion: averageOf(reps, "rangeOfMotion", "rom"),
        tempo: averageOf(reps, "duration"),
        durationSeconds: isPlank ? holdSeconds : lastAnalysisDurationSeconds,
        bestHoldSeconds: isPlank ? Number(lastPlankSummary?.bestSeconds || 0) : null,
        details: {
            ...(lastExpandedSummary?.details || {}),
            ...(lastClassificationMetadata ? { classification: lastClassificationMetadata } : {})
        }
    };

    const exerciseName = EXERCISE_NAMES[exercise] || "Workout";
    const cameraNote = Number.isFinite(lastLiveWorkoutDuration) && analyzerWorkspace?.dataset.inputMode === "camera"
        ? ` Live camera session ${formatDuration(lastLiveWorkoutDuration)}; video was analyzed in the browser and not recorded or uploaded.`
        : "";
    const plankNote = isPlank
        ? `Plank hold: ${holdSeconds.toFixed(1)} seconds of valid alignment; best uninterrupted hold ${Number(lastPlankSummary?.bestSeconds || 0).toFixed(1)} seconds. 2D estimate only.`
        : "";

    try {

        saveWorkoutButton.disabled = true;
        if (isLoggedIn() && !workoutSaveIdempotencyKey) {
            workoutSaveIdempotencyKey = globalThis.crypto?.randomUUID?.();
            if (!workoutSaveIdempotencyKey) throw new Error("Secure workout retry key generation is unavailable. Refresh and try again.");
        }

        await createWorkout({
            ...buildWorkoutRecord({ exercise, summary, reps }),
            title: `${exerciseName}${Number.isFinite(lastLiveWorkoutDuration) && analyzerWorkspace?.dataset.inputMode === "camera" ? " live" : ""} session`,
            notes: `${plankNote}${plankNote && cameraNote ? " " : ""}${cameraNote}`.trim().slice(0, 400),
        }, workoutSaveIdempotencyKey ? { idempotencyKey: workoutSaveIdempotencyKey } : {});

        workoutSaveIdempotencyKey = null;
        saveWorkoutButton.textContent = "Saved ✓";

        setText(
            saveStatusElement,
            isLoggedIn()
                ? "Saved to your history."
                : "Saved to this browser's workout history. Log in to keep it with your account."
        );
        return true;

    } catch (error) {

        console.error("Could not save workout:", error);

        saveWorkoutButton.disabled = false;

        setText(saveStatusElement, "Couldn't save this workout. " + (error.message || "Please try again."));
        return false;
    }
    });
});

// ============================================================
// START APPLICATION
// ============================================================

initializeApplication();
