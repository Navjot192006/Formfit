import { getCanvas, getCtx } from "../state.js";

// MediaPipe Pose's stable 33-landmark index map. Keeping drawing local avoids
// loading a second CDN bundle just to render the overlay.
const CONNECTIONS = [
    [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
    [11, 23], [12, 24], [23, 24], [23, 25], [25, 27],
    [27, 29], [29, 31], [24, 26], [26, 28], [28, 30], [30, 32],
    [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8],
    [9, 10]
];

const MIN_VISIBILITY = 0.35;

function isVisible(point) {
    return point && Number.isFinite(point.x) && Number.isFinite(point.y)
        && (point.visibility == null || point.visibility >= MIN_VISIBILITY);
}

export function drawPose(landmarks) {
    const canvas = getCanvas();
    const ctx = getCtx();
    if (!canvas || !ctx || !Array.isArray(landmarks)) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.strokeStyle = "rgba(83, 211, 181, 0.9)";
    ctx.fillStyle = "rgba(129, 239, 211, 0.98)";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";

    for (const [from, to] of CONNECTIONS) {
        const start = landmarks[from];
        const end = landmarks[to];
        if (!isVisible(start) || !isVisible(end)) continue;
        ctx.beginPath();
        ctx.moveTo(start.x * canvas.width, start.y * canvas.height);
        ctx.lineTo(end.x * canvas.width, end.y * canvas.height);
        ctx.stroke();
    }

    for (const point of landmarks) {
        if (!isVisible(point)) continue;
        ctx.beginPath();
        ctx.arc(point.x * canvas.width, point.y * canvas.height, 3, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}
