import { calculateAngle } from "../../geometry/calculateAngle.js";

export const MIN_VISIBILITY = 0.55;

export const SIDES = [
    { side: "left", shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27 },
    { side: "right", shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28 }
];

export function point(frame, index, threshold = MIN_VISIBILITY) {
    const item = frame?.landmarks?.[index];
    if (!item || !Number.isFinite(item.x) || !Number.isFinite(item.y)) return null;
    const visibility = Number(item.visibility ?? item.presence ?? 0);
    return visibility >= threshold ? item : null;
}

export function confidence(frame, indices, threshold = MIN_VISIBILITY) {
    const values = indices.map((index) => {
        const item = frame?.landmarks?.[index];
        if (!item || !Number.isFinite(item.x) || !Number.isFinite(item.y)) return 0;
        return Number(item.visibility ?? item.presence ?? 0);
    });
    return values.length && values.every((value) => Number.isFinite(value) && value >= threshold)
        ? Math.min(...values)
        : 0;
}

function angleIndices(side, joint) {
    const def = SIDES.find((item) => item.side === side);
    if (!def) return null;
    if (joint === "elbow") return [def.shoulder, def.elbow, def.wrist];
    if (joint === "knee") return [def.hip, def.knee, def.ankle];
    if (joint === "hip") return [def.shoulder, def.hip, def.knee];
    if (joint === "shoulder") return [def.hip, def.shoulder, def.elbow];
    return null;
}

export function angle(frame, side, joint) {
    const indices = angleIndices(side, joint);
    if (!indices || indices.some((index) => !point(frame, index))) return null;
    const def = SIDES.find((item) => item.side === side);
    const cacheKey = `${side}${joint[0].toUpperCase()}${joint.slice(1)}`;
    const cached = frame?.angles?.[cacheKey];
    if (Number.isFinite(cached)) return cached;
    const indexMap = {
        elbow: [def.shoulder, def.elbow, def.wrist],
        knee: [def.hip, def.knee, def.ankle],
        hip: [def.shoulder, def.hip, def.knee],
        shoulder: [def.hip, def.shoulder, def.elbow]
    };
    return calculateAngle(...indexMap[joint].map((index) => point(frame, index)));
}

export function pointLineOffset(pointValue, start, end) {
    if (!pointValue || !start || !end) return null;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-4) return null;
    return Math.abs(dx * (start.y - pointValue.y) - (start.x - pointValue.x) * dy) / length;
}

export function bodyAlignment(frame, side = "left") {
    const def = SIDES.find((item) => item.side === side);
    if (!def) return null;
    const shoulder = point(frame, def.shoulder);
    const hip = point(frame, def.hip);
    const ankle = point(frame, def.ankle);
    if (!shoulder || !hip || !ankle) return null;
    const length = Math.hypot(ankle.x - shoulder.x, ankle.y - shoulder.y);
    if (length < 0.1) return null;
    return {
        deviation: pointLineOffset(hip, shoulder, ankle) / length,
        verticalSlope: Math.abs(ankle.y - shoulder.y) / length
    };
}

export function torsoInclination(frame, side = "left") {
    const def = SIDES.find((item) => item.side === side);
    const shoulder = def && point(frame, def.shoulder);
    const hip = def && point(frame, def.hip);
    if (!shoulder || !hip) return null;
    const dx = shoulder.x - hip.x;
    const dy = hip.y - shoulder.y;
    if (Math.hypot(dx, dy) < 1e-4) return null;
    return Math.atan2(Math.abs(dx), Math.abs(dy)) * 180 / Math.PI;
}

export function armElevation(frame, side = "left") {
    const def = SIDES.find((item) => item.side === side);
    const shoulder = def && point(frame, def.shoulder);
    const elbow = def && point(frame, def.elbow);
    if (!shoulder || !elbow) return null;
    const horizontal = Math.abs(elbow.x - shoulder.x);
    const upward = shoulder.y - elbow.y;
    if (Math.hypot(horizontal, upward) < 1e-4) return null;
    return Math.atan2(upward, horizontal) * 180 / Math.PI;
}

export function chooseSide(frame, measure, requiredLandmarks) {
    return SIDES.map((def) => ({
        ...def,
        value: measure(frame, def.side),
        confidence: confidence(frame, requiredLandmarks(def))
    })).filter((item) => item.confidence > 0 && Number.isFinite(item.value))
        .sort((a, b) => b.confidence - a.confidence)[0] || null;
}

export function makeRep({ repNumber, side, startTime, endTime, topAngle, bottomAngle, feedback = [], metrics = {}, ...extra }) {
    const start = Number.isFinite(startTime) ? startTime : 0;
    const end = Number.isFinite(endTime) ? endTime : start;
    return {
        repNumber,
        side,
        startTime: start,
        endTime: end,
        duration: Math.max(0, end - start),
        topAngle: Number.isFinite(topAngle) ? topAngle : null,
        bottomAngle: Number.isFinite(bottomAngle) ? bottomAngle : null,
        rangeOfMotion: Number.isFinite(topAngle) && Number.isFinite(bottomAngle)
            ? Math.abs(topAngle - bottomAngle)
            : null,
        formScore: null,
        confidence: null,
        feedback,
        metrics,
        ...extra
    };
}

export function visible(frame, indices) {
    return confidence(frame, indices) > 0;
}

export function timeOf(frame, fallback = 0) {
    return Number.isFinite(frame?.time) ? frame.time : fallback;
}

export function mean(values) {
    const valid = values.filter(Number.isFinite);
    return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}

export function pushSmoothed(values, value, windowSize = 3) {
    values.push(value);
    if (values.length > windowSize) values.shift();
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

export function hasTrackingGap(previousTime, currentTime, maxGapSeconds) {
    return Number.isFinite(previousTime) && Number.isFinite(currentTime) &&
        currentTime - previousTime > maxGapSeconds;
}
