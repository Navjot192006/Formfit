import {
    setPoseLandmarker,
    setPoseLandmarkerReady,
    setAnalysisStatus
} from "../state.js";
import { createPoseLandmarkerLoader } from "./poseLandmarkerLoader.js";

const WASM_ROOT = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";
let loader = null;
let initialization = null;
let initializationGeneration = 0;

function withTimeout(promise, timeoutMs) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("MediaPipe library loading timed out.")), timeoutMs);
        })
    ]).finally(() => clearTimeout(timer));
}

export async function initializePoseLandmarker() {
    if (initialization) return initialization;
    const generation = initializationGeneration;
    initialization = (async () => {
        setAnalysisStatus("loading");
        try {
            if (!loader) {
                const visionTasks = await withTimeout(
                    import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14"),
                    30000
                );
                if (generation !== initializationGeneration) throw new Error("MediaPipe initialization was cancelled.");
                loader = createPoseLandmarkerLoader({
                    FilesetResolver: visionTasks.FilesetResolver,
                    PoseLandmarker: visionTasks.PoseLandmarker,
                    wasmRoot: WASM_ROOT,
                    modelAssetPath: MODEL_URL
                });
            }
            const activeLoader = loader;
            const landmarker = await activeLoader.load();
            if (generation !== initializationGeneration) {
                activeLoader.dispose();
                throw new Error("MediaPipe initialization was cancelled.");
            }
            setPoseLandmarker(landmarker);
            setPoseLandmarkerReady(true);
            setAnalysisStatus("idle");
            return landmarker;
        } catch (error) {
            setPoseLandmarkerReady(false);
            setAnalysisStatus("error");
            console.error("Failed to load Pose Landmarker:", error);
            throw error;
        } finally {
            if (generation === initializationGeneration) initialization = null;
        }
    })();
    return initialization;
}

export function disposePoseLandmarker() {
    initializationGeneration += 1;
    loader?.dispose();
    loader = null;
    initialization = null;
    setPoseLandmarker(null);
    setPoseLandmarkerReady(false);
}
