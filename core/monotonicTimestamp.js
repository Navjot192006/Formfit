export function createMonotonicTimestampMapper() {
    let lastTimestamp = -1;
    let offset = 0;

    const map = (sourceTimestamp) => {
        if (!Number.isFinite(sourceTimestamp) || sourceTimestamp < 0) {
            throw new RangeError("Pose timestamps must be finite, non-negative milliseconds.");
        }

        const source = Math.round(sourceTimestamp);
        let mapped = source + offset;
        if (mapped <= lastTimestamp) {
            offset += lastTimestamp + 1 - mapped;
            mapped = source + offset;
        }
        lastTimestamp = mapped;
        return mapped;
    };

    map.reset = () => {
        lastTimestamp = -1;
        offset = 0;
    };

    return map;
}
