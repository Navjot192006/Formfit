// ============================================================
// processVideo.js
// Main per-frame MediaPipe processing pipeline
// ============================================================
//
// Responsibilities:
// 1. Read the current video frame
// 2. Run MediaPipe pose detection
// 3. Smooth landmarks
// 4. Draw the skeleton
// 5. Store canonical frame data in poseHistory
//
// Rep detection and form analysis happen AFTER video processing:
// detectSquatReps() → analyzeRep()
//
// ============================================================

import {
    getPoseLandmarker,
    getPoseLandmarkerReady,

    getVideo,
    getCanvas,
    getCtx,

    getLastVideoTime,
    setLastVideoTime,
    getLastLiveTimestamp,
    setLastLiveTimestamp,
    getLiveWorkoutStartedAt,
    getSelectedExercise,

    setCurrentVideoTime,
    incrementCurrentFrame,

    addPoseHistory,

    setIsProcessingVideo
} from "../state.js";


import {
    smoothLandmarks,
    resetSmoothing
} from "../landmarks/smoothLandmarks.js";


import {
    calculateAngle
} from "../geometry/calculateAngle.js";


import {
    drawPose
} from "./drawPose.js";

import { createMonotonicTimestampMapper } from "./monotonicTimestamp.js";


function reportLivePose(video, found, frame = null) {
    if (!video?.srcObject) return;

    if (!found) {
        const canvas = getCanvas();
        const ctx = getCtx();
        if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    video.dispatchEvent(new CustomEvent("formfit:pose", {
        detail: { found, frame }
    }));
}

function recordMissingPoseFrame(video, time = null) {
    // A recovered pose must start from its own current coordinates instead of
    // being blended with the last frame from before an occlusion.
    resetSmoothing();
    const startedAt = getLiveWorkoutStartedAt();
    const frameTime = Number.isFinite(time) ? time
        : video?.srcObject && Number.isFinite(startedAt)
            ? Math.max(0, (performance.now() - startedAt) / 1000)
            : Number(video?.currentTime || 0);
    const frameData = {
        frame: incrementCurrentFrame(),
        time: frameTime,
        landmarks: Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0, presence: 0 })),
        angles: {}
    };
    // Keep gap markers for the five new state-machine detectors. Leave the
    // established Squat and Curl analysis histories unchanged.
    if (["push-up", "lunge", "deadlift", "shoulder-press", "plank"].includes(getSelectedExercise())) {
        addPoseHistory(frameData);
    }
    reportLivePose(video, false, frameData);
}


let videoProcessingLoopActive = false;
let videoProcessingFrameId = null;
const mapPoseTimestampMs = createMonotonicTimestampMapper();

export function resetPoseProcessingTimestamp() {
    mapPoseTimestampMs.reset();
}


function scheduleVideoProcessingFrame() {
    if (!videoProcessingLoopActive || videoProcessingFrameId !== null) return;
    videoProcessingFrameId = requestAnimationFrame(() => {
        videoProcessingFrameId = null;
        processVideoFrame();
    });
}


export function startVideoProcessingLoop() {
    if (videoProcessingLoopActive) return;
    videoProcessingLoopActive = true;
    scheduleVideoProcessingFrame();
}


export function stopVideoProcessingLoop() {
    videoProcessingLoopActive = false;
    if (videoProcessingFrameId !== null) {
        cancelAnimationFrame(videoProcessingFrameId);
        videoProcessingFrameId = null;
    }
}


// ============================================================
// PROCESS VIDEO
// ============================================================

function processVideoFrame() {

    if (!videoProcessingLoopActive) return;

    const landmarker =
        getPoseLandmarker();

    const landmarkerReady =
        getPoseLandmarkerReady();

    const video =
        getVideo();

    const canvas =
        getCanvas();

    const ctx =
        getCtx();


    // ========================================================
    // SAFETY CHECKS
    // ========================================================

    if (
        !landmarkerReady ||
        !landmarker
    ) {

        scheduleVideoProcessingFrame();

        return;
    }


    if (!video) {

        scheduleVideoProcessingFrame();

        return;
    }


    if (
        video.paused ||
        video.ended
    ) {

        stopVideoProcessingLoop();
        setIsProcessingVideo(
            false
        );

        return;
    }


    try {

        // ====================================================
        // CURRENT VIDEO TIME
        // ====================================================

        const currentTime =
            video.currentTime;

        const isLiveCamera =
            Boolean(video.srcObject);

        const liveStartedAt =
            getLiveWorkoutStartedAt();

        const frameTime = isLiveCamera && Number.isFinite(liveStartedAt)
            ? Math.max(0, (performance.now() - liveStartedAt) / 1000)
            : currentTime;


        setCurrentVideoTime(
            frameTime
        );


        // ====================================================
        // PREVENT DUPLICATE FRAME PROCESSING
        // ====================================================

        const lastVideoTime =
            getLastVideoTime();


        if (
            currentTime ===
            lastVideoTime
        ) {

            scheduleVideoProcessingFrame();

            return;
        }


        setLastVideoTime(
            currentTime
        );


        // ====================================================
        // MEDIAPIPE TIMESTAMP
        // ====================================================

        const sourceTimestampMs = isLiveCamera
            ? Math.max(Math.round(performance.now()), getLastLiveTimestamp() + 1)
            : Math.round(currentTime * 1000);
        const timestampMs = mapPoseTimestampMs(sourceTimestampMs);
        if (isLiveCamera) setLastLiveTimestamp(timestampMs);


        // ====================================================
        // RUN POSE DETECTION
        // ====================================================

        const results =
            landmarker.detectForVideo(
                video,
                timestampMs
            );


        // ====================================================
        // VALIDATE RESULTS
        // ====================================================

        if (
            !results ||
            !results.landmarks ||
            results.landmarks.length === 0
        ) {

            recordMissingPoseFrame(video, frameTime);

            scheduleVideoProcessingFrame();

            return;
        }


        const rawLandmarks =
            results.landmarks[0];


        if (
            !rawLandmarks ||
            rawLandmarks.length < 33
        ) {

            recordMissingPoseFrame(video, frameTime);

            scheduleVideoProcessingFrame();

            return;
        }


        // ====================================================
        // TEMPORAL SMOOTHING
        // ====================================================

        const landmarks =
            smoothLandmarks(
                rawLandmarks
            );


        if (
            !landmarks ||
            landmarks.length < 33
        ) {

            recordMissingPoseFrame(video, frameTime);

            scheduleVideoProcessingFrame();

            return;
        }


        // ====================================================
        // DRAW SKELETON
        // ====================================================

        if (
            canvas &&
            ctx
        ) {

            drawPose(
                landmarks
            );

        }


        // ====================================================
        // COPY LANDMARKS
        // ====================================================
        //
        // Never store the MediaPipe landmark objects directly.
        //

        const storedLandmarks =
            landmarks.map(
                (point) => ({

                    x:
                        point.x,

                    y:
                        point.y,

                    z:
                        point.z,

                    visibility:
                        point.visibility ?? 0,

                    presence:
                        point.presence ?? 0

                })
            );


        // ====================================================
        // CALCULATE BASIC ANGLES
        // ====================================================
        //
        // These are stored with each frame so the downstream
        // squat detector can reuse them.
        //

        const storedAngles = {

            leftKnee:
                calculateAngle(
                    storedLandmarks[23],
                    storedLandmarks[25],
                    storedLandmarks[27]
                ),

            rightKnee:
                calculateAngle(
                    storedLandmarks[24],
                    storedLandmarks[26],
                    storedLandmarks[28]
                ),

            leftElbow:
                calculateAngle(
                    storedLandmarks[11],
                    storedLandmarks[13],
                    storedLandmarks[15]
                ),

            rightElbow:
                calculateAngle(
                    storedLandmarks[12],
                    storedLandmarks[14],
                    storedLandmarks[16]
                ),

            leftHip:
                calculateAngle(
                    storedLandmarks[11],
                    storedLandmarks[23],
                    storedLandmarks[25]
                ),

            rightHip:
                calculateAngle(
                    storedLandmarks[12],
                    storedLandmarks[24],
                    storedLandmarks[26]
                )

        };


        // ====================================================
        // BUILD FRAME DATA
        // ====================================================

        const frameData = {

            frame:
                incrementCurrentFrame(),

            time:
                frameTime,

            landmarks:
                storedLandmarks,

            angles:
                storedAngles

        };


        // ====================================================
        // STORE CANONICAL FRAME DATA
        // ====================================================
        //
        // poseHistory is now the single source of truth.
        //

        addPoseHistory(
            frameData
        );


        reportLivePose(video, true, frameData);


        // ====================================================
        // PROCESS NEXT VIDEO FRAME
        // ====================================================

        scheduleVideoProcessingFrame();

    }

    catch (error) {

        console.error(
            "Pose detection error:",
            error
        );


        recordMissingPoseFrame(video);


        scheduleVideoProcessingFrame();

    }

}
