"use strict";

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 2_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_TOKENS = 8_000;

class AiProviderError extends Error {
    constructor(code, message, status = 503) {
        super(message);
        this.name = "AiProviderError";
        this.code = code;
        this.status = status;
    }
}

function readAiProviderConfig(env = process.env) {
    const provider = String(env.AI_PROVIDER || "openai").trim().toLowerCase();
    if (provider !== "openai") {
        throw new AiProviderError("AI_PROVIDER_UNSUPPORTED", "The configured AI provider is not supported.", 503);
    }
    return {
        provider,
        apiKey: typeof env.OPENAI_API_KEY === "string" ? env.OPENAI_API_KEY.trim() : "",
        model: typeof env.OPENAI_MODEL === "string" ? env.OPENAI_MODEL.trim() : ""
    };
}

function safeProviderStatus(env = process.env) {
    try {
        const config = readAiProviderConfig(env);
        return { provider: config.provider, configured: Boolean(config.apiKey && config.model), model: config.model || null };
    } catch {
        return { provider: null, configured: false, model: null };
    }
}

function getOutputText(payload) {
    if (payload?.status === "incomplete") {
        throw new AiProviderError("AI_PROVIDER_INCOMPLETE", "The AI response was incomplete. Please try again.", 502);
    }
    const content = Array.isArray(payload?.output)
        ? payload.output.flatMap((item) => Array.isArray(item?.content) ? item.content : [])
        : [];
    if (content.some((item) => item?.type === "refusal")) {
        throw new AiProviderError("AI_PROVIDER_REFUSAL", "The AI provider could not create this recommendation.", 422);
    }
    const text = content.find((item) => item?.type === "output_text")?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 64_000) {
        throw new AiProviderError("AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an unusable response.", 502);
    }
    return text;
}

function createOpenAiProvider({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs, maxOutputTokens } = {}) {
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
    const config = readAiProviderConfig(env);
    const resolvedTimeout = timeoutMs ?? Number(env.AI_REQUEST_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
    const resolvedOutputLimit = maxOutputTokens ?? Number(env.AI_MAX_OUTPUT_TOKENS || DEFAULT_MAX_OUTPUT_TOKENS);
    if (!Number.isInteger(resolvedTimeout) || resolvedTimeout < 1_000 || resolvedTimeout > MAX_TIMEOUT_MS) {
        throw new TypeError(`AI request timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds.`);
    }
    if (!Number.isInteger(resolvedOutputLimit) || resolvedOutputLimit < 1 || resolvedOutputLimit > MAX_OUTPUT_TOKENS) {
        throw new TypeError(`AI output token limit must be between 1 and ${MAX_OUTPUT_TOKENS}.`);
    }

    return {
        provider: config.provider,
        model: config.model || null,
        configured: Boolean(config.apiKey && config.model),
        async generateStructuredOutput({ schema, schemaName = "formfit_plan", instructions, input }) {
            if (!config.apiKey || !config.model) {
                throw new AiProviderError("AI_PROVIDER_NOT_CONFIGURED", "AI plan generation is not configured.", 503);
            }
            if (!schema || typeof schema !== "object" || Array.isArray(schema) ||
                typeof instructions !== "string" || !instructions.trim() || instructions.length > 8_000 ||
                input === undefined) {
                throw new TypeError("Provide a JSON schema, instructions, and input for structured generation.");
            }
            if (typeof schemaName !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(schemaName)) {
                throw new TypeError("Schema name must contain 1 to 64 letters, digits, underscores, or hyphens.");
            }

            let serializedInput;
            try {
                serializedInput = JSON.stringify(input);
            } catch {
                throw new TypeError("AI input must be JSON serializable.");
            }
            if (typeof serializedInput !== "string" || serializedInput.length > 32_000) {
                throw new TypeError("AI input must be no larger than 32000 characters.");
            }

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), resolvedTimeout);
            try {
                let response;
                try {
                    response = await fetchImpl(OPENAI_RESPONSES_URL, {
                        method: "POST",
                        headers: {
                            "Authorization": `Bearer ${config.apiKey}`,
                            "Content-Type": "application/json"
                        },
                        signal: controller.signal,
                        body: JSON.stringify({
                            model: config.model,
                            store: false,
                            max_output_tokens: resolvedOutputLimit,
                            instructions: instructions.trim(),
                            input: serializedInput,
                            text: {
                                format: {
                                    type: "json_schema",
                                    name: schemaName,
                                    strict: true,
                                    schema
                                }
                            }
                        })
                    });
                } catch (error) {
                    if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
                        throw new AiProviderError("AI_PROVIDER_TIMEOUT", "The AI provider took too long to respond.", 504);
                    }
                    throw new AiProviderError("AI_PROVIDER_UNAVAILABLE", "The AI provider is temporarily unavailable.", 503);
                }

                if (!response?.ok) {
                    if (response?.status === 429) {
                        throw new AiProviderError("AI_PROVIDER_RATE_LIMITED", "The AI provider is temporarily rate limited.", 503);
                    }
                    if (response?.status >= 500) {
                        throw new AiProviderError("AI_PROVIDER_UNAVAILABLE", "The AI provider is temporarily unavailable.", 503);
                    }
                    throw new AiProviderError("AI_PROVIDER_REQUEST_REJECTED", "The AI provider rejected the generation request.", 502);
                }

                let payload;
                try {
                    payload = await response.json();
                } catch {
                    throw new AiProviderError("AI_PROVIDER_INVALID_RESPONSE", "The AI provider returned an unusable response.", 502);
                }
                const outputText = getOutputText(payload);
                try {
                    return JSON.parse(outputText);
                } catch {
                    throw new AiProviderError("AI_PROVIDER_INVALID_JSON", "The AI provider returned invalid structured data.", 502);
                }
            } finally {
                clearTimeout(timer);
            }
        }
    };
}

module.exports = {
    AiProviderError,
    OPENAI_RESPONSES_URL,
    createOpenAiProvider,
    readAiProviderConfig,
    safeProviderStatus
};
