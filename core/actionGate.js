// Prevent overlapping async UI actions and optionally lock after success.
export function createActionGate({ lockAfterSuccess = false } = {}) {
    let running = false;
    let completed = false;

    return {
        async run(action) {
            if (running || completed) return { ignored: true };
            running = true;
            try {
                const value = await action();
                if (lockAfterSuccess && value !== false) completed = true;
                return { ignored: false, value };
            } finally {
                running = false;
            }
        },
        reset() {
            if (!running) completed = false;
        },
        get running() { return running; },
        get completed() { return completed; }
    };
}
