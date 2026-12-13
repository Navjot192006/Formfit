"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    AiProviderError,
    OPENAI_RESPONSES_URL,
    createOpenAiProvider,
    readAiProviderConfig,
    safeProviderStatus
} = require("../server/ai-provider.cjs");

const env = { AI_PROVIDER: "openai", OPENAI_API_KEY: "test-secret-never-log", OPENAI_MODEL: "test-model" };
const response = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });
const output = (text) => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] });

test("OpenAI adapter requests strict structured JSON and parses the response", async () => {
    let requestedUrl;
    let requested;
    const provider = createOpenAiProvider({
        env,
        fetchImpl: async (url, options) => {
            requestedUrl = url;
            requested = options;
            return response(output('{"ok":true,"days":[]}'));
        }
    });

    const result = await provider.generateStructuredOutput({
        schemaName: "weekly_plan",
        schema: { type: "object", additionalProperties: false, properties: { ok: { type: "boolean" } }, required: ["ok"] },
        instructions: "Return plan JSON.",
        input: { goal: "strength" }
    });

    assert.deepEqual(result, { ok: true, days: [] });
    assert.equal(requestedUrl, OPENAI_RESPONSES_URL);
    assert.equal(requested.method, "POST");
    assert.equal(requested.headers.Authorization, "Bearer test-secret-never-log");
    assert.equal(requested.signal instanceof AbortSignal, true);
    const body = JSON.parse(requested.body);
    assert.equal(body.model, "test-model");
    assert.equal(body.store, false);
    assert.equal(body.text.format.type, "json_schema");
    assert.equal(body.text.format.strict, true);
    assert.equal(body.text.format.name, "weekly_plan");
    assert.deepEqual(body.text.format.schema, { type: "object", additionalProperties: false, properties: { ok: { type: "boolean" } }, required: ["ok"] });
    assert.equal(body.input, '{"goal":"strength"}');
    assert.equal(JSON.stringify(result).includes(env.OPENAI_API_KEY), false);
});

test("provider configuration defaults to OpenAI and status never exposes the API key", () => {
    assert.deepEqual(readAiProviderConfig({ OPENAI_API_KEY: " key ", OPENAI_MODEL: " model " }), {
        provider: "openai", apiKey: "key", model: "model"
    });
    assert.deepEqual(safeProviderStatus(env), { provider: "openai", configured: true, model: "test-model" });
    assert.equal(JSON.stringify(safeProviderStatus(env)).includes(env.OPENAI_API_KEY), false);
    assert.deepEqual(safeProviderStatus({ AI_PROVIDER: "another" }), { provider: null, configured: false, model: null });
});

test("missing key or model fails safely without making a provider request", async () => {
    let calls = 0;
    const provider = createOpenAiProvider({ env: { AI_PROVIDER: "openai" }, fetchImpl: async () => { calls += 1; } });
    assert.equal(provider.configured, false);
    await assert.rejects(provider.generateStructuredOutput({
        schema: {}, instructions: "Generate", input: {}
    }), (error) => error instanceof AiProviderError && error.code === "AI_PROVIDER_NOT_CONFIGURED");
    assert.equal(calls, 0);
});

test("unsupported provider, timeout configuration, and invalid schemas are rejected", async () => {
    assert.throws(() => createOpenAiProvider({ env: { AI_PROVIDER: "gemini", OPENAI_API_KEY: "x", OPENAI_MODEL: "y" } }),
        (error) => error.code === "AI_PROVIDER_UNSUPPORTED");
    assert.throws(() => createOpenAiProvider({ env, timeoutMs: 999 }), /timeout must be/);
    const provider = createOpenAiProvider({ env, fetchImpl: async () => response(output("{}")) });
    await assert.rejects(provider.generateStructuredOutput({ schema: {}, schemaName: "bad name", instructions: "Generate", input: {} }), /Schema name/);
    await assert.rejects(provider.generateStructuredOutput({ schema: {}, instructions: "Generate", input: undefined }), /schema, instructions, and input/);
});

test("provider timeout aborts the request and returns a safe error", async () => {
    const provider = createOpenAiProvider({
        env,
        timeoutMs: 1_000,
        fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => reject(Object.assign(new Error("secret transport detail"), { name: "AbortError" })), { once: true });
        })
    });
    await assert.rejects(provider.generateStructuredOutput({ schema: {}, instructions: "Generate", input: {} }), (error) => {
        assert.equal(error.code, "AI_PROVIDER_TIMEOUT");
        assert.equal(error.message.includes("secret transport detail"), false);
        return true;
    });
});

test("provider HTTP failures, refusal, incomplete output, and invalid JSON are normalized", async (t) => {
    const cases = [
        ["rate limit", response({}, 429), "AI_PROVIDER_RATE_LIMITED"],
        ["server error", response({}, 503), "AI_PROVIDER_UNAVAILABLE"],
        ["request rejection", response({}, 400), "AI_PROVIDER_REQUEST_REJECTED"],
        ["refusal", response({ status: "completed", output: [{ content: [{ type: "refusal", refusal: "private details" }] }] }), "AI_PROVIDER_REFUSAL"],
        ["incomplete", response({ status: "incomplete", output: [] }), "AI_PROVIDER_INCOMPLETE"],
        ["invalid JSON", response(output("not json")), "AI_PROVIDER_INVALID_JSON"],
        ["malformed envelope", response({ status: "completed", output: [] }), "AI_PROVIDER_INVALID_RESPONSE"]
    ];
    for (const [name, result, code] of cases) {
        await t.test(name, async () => {
            const provider = createOpenAiProvider({ env, fetchImpl: async () => result });
            await assert.rejects(provider.generateStructuredOutput({ schema: {}, instructions: "Generate", input: {} }), (error) => {
                assert.equal(error.code, code);
                assert.equal(error.message.includes(env.OPENAI_API_KEY), false);
                return true;
            });
        });
    }
});

test("network errors are hidden behind a safe provider error", async () => {
    const provider = createOpenAiProvider({ env, fetchImpl: async () => { throw new Error("network includes secret details"); } });
    await assert.rejects(provider.generateStructuredOutput({ schema: {}, instructions: "Generate", input: {} }), (error) => {
        assert.equal(error.code, "AI_PROVIDER_UNAVAILABLE");
        assert.equal(error.message.includes("secret details"), false);
        return true;
    });
});
