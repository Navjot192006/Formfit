export function createPoseLandmarkerLoader({
    FilesetResolver,
    PoseLandmarker,
    wasmRoot,
    modelAssetPath,
    timeoutMs = 30000
}) {
    let pending = null;
    let loaded = null;
    let disposed = false;

    async function load() {
        if (disposed) throw new Error("MediaPipe loader has been disposed.");
        if (loaded) return loaded;
        if (pending) return pending;
        pending = (async () => {
            let timer;
            let timedOut = false;
            try {
                const timeout = new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        timedOut = true;
                        reject(new Error("MediaPipe model loading timed out."));
                    }, timeoutMs);
                });
                const operation = (async () => {
                    const vision = await FilesetResolver.forVisionTasks(wasmRoot);
                    const landmarker = await PoseLandmarker.createFromOptions(vision, {
                        baseOptions: { modelAssetPath },
                        runningMode: "VIDEO",
                        numPoses: 1,
                        minPoseDetectionConfidence: 0.5,
                        minPosePresenceConfidence: 0.5,
                        minTrackingConfidence: 0.5
                    });
                    if (timedOut || disposed) {
                        landmarker.close?.();
                        throw new Error(timedOut
                            ? "MediaPipe model loading timed out."
                            : "MediaPipe loader has been disposed.");
                    }
                    return landmarker;
                })();
                loaded = await Promise.race([operation, timeout]);
                return loaded;
            } finally {
                clearTimeout(timer);
                pending = null;
            }
        })();
        return pending;
    }

    function dispose() {
        disposed = true;
        const current = loaded;
        loaded = null;
        current?.close?.();
    }

    return { load, dispose, get instance() { return loaded; } };
}
