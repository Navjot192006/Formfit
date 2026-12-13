"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { openDatabase, createDatabaseStore, consumeGenerationAttempt } = require("./database.cjs");
const { createOpenAiProvider } = require("./ai-provider.cjs");
const {
    buildDietPlanInput,
    dietPlanInstructions,
    dietPlanSchema,
    generateRuleBasedDietPlan,
    validateDietPlan,
    validateDietaryPreferences
} = require("./diet-plan-generator.cjs");
const {
    assertSupportedRuleProfile,
    buildExercisePlanInput,
    exercisePlanInstructions,
    exercisePlanSchema,
    generateRuleBasedExercisePlan,
    getCompatibleExercises,
    validateGeneratedPlanRules
} = require("./exercise-plan-generator.cjs");
const { exercises: EXERCISES } = require("../exercise-config.json");
const EXERCISE_IDS = new Set(EXERCISES.map(({ id }) => id));
const { exercises: LIBRARY_EXERCISES } = require("../exercise-library.json");
const LIBRARY_EXERCISE_IDS = new Set(LIBRARY_EXERCISES.map(({ id }) => id));
const FITNESS_GOALS = new Set(["muscle-gain", "fat-loss", "general-fitness", "strength", "endurance", "flexibility"]);
const EXPERIENCE_LEVELS = new Set(["beginner", "intermediate", "advanced"]);
const PLANNER_EQUIPMENT = new Set(["bodyweight", "dumbbells", "barbell", "resistance-bands", "gym-machines", "kettlebells"]);
const FITNESS_PROFILE_FIELDS = new Set([
    "fitnessGoal", "experienceLevel", "equipment", "equipmentCustom", "workoutDays",
    "durationMinutes", "preferredExerciseIds", "avoidedExerciseIds", "setting"
]);

const SESSION_COOKIE = "ff_session";
const LIVE_SERVER_ORIGINS = new Set([
    "http://127.0.0.1:5500",
    "http://localhost:5500"
]);
const GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID ||
    "488339339167-trleruvrpb86erfi00ekh1ta9vq5tmvs.apps.googleusercontent.com";
const PUBLIC_USER_SQL =
    "SELECT id, name, email, provider, picture, role, created_at AS \"createdAt\" FROM users WHERE id = ?";
const MAX_BODY_BYTES = 1024 * 1024;
const PASSWORD_ITERATIONS = 210000;

class HttpError extends Error {
    constructor(status, code, message, headers = {}, details = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.headers = headers;
        this.details = details;
    }
}

function fail(status, code, message, headers = {}, details = {}) {
    throw new HttpError(status, code, message, headers, details);
}

async function enforceGenerationRateLimit(db, userId, nowMs = Date.now()) {
    const result = await consumeGenerationAttempt(db, userId, nowMs);
    if (!result.allowed) {
        fail(429, "GENERATION_RATE_LIMITED", "You have reached the limit of 5 AI or rules-based generation attempts in 60 minutes.", {
            "Retry-After": String(result.retryAfterSeconds)
        }, { retryAfterSeconds: result.retryAfterSeconds });
    }
}

function isUniqueViolation(error) {
    return error?.code === "23505" || String(error?.message || "").includes("UNIQUE");
}

function sendJson(res, status, value, headers = {}) {
    const body = JSON.stringify(value);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
        ...headers
    });
    res.end(body);
}

function sendNoContent(res, headers = {}) {
    res.writeHead(204, { "Cache-Control": "no-store", ...headers });
    res.end();
}

function parseCookies(req) {
    const out = Object.create(null);
    for (const part of (req.headers.cookie || "").split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        const name = part.slice(0, index).trim();
        try {
            out[name] = decodeURIComponent(part.slice(index + 1).trim());
        } catch {
            out[name] = "";
        }
    }
    return out;
}


function setCookie(res, token, req, maxAge) {
    const isProduction = process.env.NODE_ENV === "production";

    const pieces = [
        SESSION_COOKIE + "=" + encodeURIComponent(token),
        "Path=/",
        "HttpOnly",
        `SameSite=${isProduction ? "None" : "Lax"}`
    ];

    if (Number.isFinite(maxAge)) {
        pieces.push("Max-Age=" + String(maxAge));
    }

    if (req.socket.encrypted || isProduction) {
        pieces.push("Secure");
    }

    res.setHeader("Set-Cookie", pieces.join("; "));
}



function clearCookie(res, req) {
    const isProduction = process.env.NODE_ENV === "production";

    const pieces = [
        SESSION_COOKIE + "=",
        "Path=/",
        "HttpOnly",
        `SameSite=${isProduction ? "None" : "Lax"}`,
        "Max-Age=0"
    ];

    if (req.socket.encrypted || isProduction) {
        pieces.push("Secure");
    }

    res.setHeader("Set-Cookie", pieces.join("; "));
}


function tokenHash(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

async function findSession(req, db) {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (!token) return null;
    return await db.prepare(
        "SELECT token_hash, user_id, guest_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?"
    ).get(tokenHash(token), new Date().toISOString()) || null;
}

async function createSession(db, owner, maxAgeSeconds) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + maxAgeSeconds * 1000).toISOString();
    await db.prepare(
        "INSERT INTO sessions (token_hash, user_id, guest_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run(
        tokenHash(token),
        owner.userId || null,
        owner.guestId || null,
        now.toISOString(),
        expiresAt
    );
    return token;
}

async function activateUserSession(req, res, db, userId, maxAgeSeconds, cookieMaxAge = maxAgeSeconds) {
    const previous = await findSession(req, db);
    if (previous) {
        if (previous.guest_id) {
            await db.prepare("UPDATE workouts SET user_id = ?, guest_id = NULL WHERE guest_id = ?")
                .run(userId, previous.guest_id);
        }
        await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(previous.token_hash);
    }
    const token = await createSession(db, { userId }, maxAgeSeconds);
    setCookie(res, token, req, cookieMaxAge);
}

async function ownerForWorkouts(req, res, db) {
    const session = await findSession(req, db);
    if (session) {
        return session.user_id
            ? { userId: session.user_id, guestId: null }
            : { userId: null, guestId: session.guest_id };
    }

    const guestId = crypto.randomUUID();
    const token = await createSession(db, { guestId }, 365 * 24 * 60 * 60);
    setCookie(res, token, req, 365 * 24 * 60 * 60);
    return { userId: null, guestId };
}

async function requireUser(req, db) {
    const session = await findSession(req, db);
    if (!session || !session.user_id) fail(401, "AUTH_REQUIRED", "Please log in to continue.");
    const user = await db.prepare(PUBLIC_USER_SQL).get(session.user_id);
    if (!user) fail(401, "AUTH_REQUIRED", "Please log in to continue.");
    return user;
}

async function requireTeacher(req, db) {
    const user = await requireUser(req, db);
    if (user.role !== "teacher") fail(403, "TEACHER_REQUIRED", "Teacher access is required.");
    return user;
}


function validatedOrigin(req, configuredFrontendOrigins = process.env.FRONTEND_ORIGIN || "") {
    const origin = req.headers.origin;
    if (!origin) return null;

    let parsed;

    try {
        parsed = new URL(origin);
    } catch {
        fail(403, "ORIGIN_DENIED", "This request origin is not allowed.");
    }

    const protocol = req.socket.encrypted ? "https:" : "http:";

    const sameOrigin =
        parsed.host.toLowerCase() ===
            String(req.headers.host || "").toLowerCase()
        && parsed.protocol === protocol;

    // Allow configured production frontend origins.
    const productionOrigins = configuredFrontendOrigins
        .split(",")
        .map(value => value.trim())
        .filter(Boolean);

    // Keep existing local development origins.
    const allowedLiveServer =
        process.env.NODE_ENV !== "production" &&
        LIVE_SERVER_ORIGINS.has(parsed.origin);

    const allowedProductionOrigin =
        productionOrigins.includes(parsed.origin);

    if (
        !sameOrigin &&
        !allowedLiveServer &&
        !allowedProductionOrigin
    ) {
        fail(403, "ORIGIN_DENIED", "This request origin is not allowed.");
    }

    return parsed.origin;
}


function applyApiCors(req, res, configuredFrontendOrigins) {
    const origin = validatedOrigin(req, configuredFrontendOrigins);
    if (!origin) return;
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
    if (req.method.toUpperCase() === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key");
        res.setHeader("Access-Control-Max-Age", "600");
    }
}

async function readJson(req) {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!contentType.startsWith("application/json")) {
        fail(415, "JSON_REQUIRED", "Send this request as application/json.");
    }

    let size = 0;
    let tooLarge = false;
    const chunks = [];
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
            tooLarge = true;
            continue;
        }
        chunks.push(chunk);
    }
    if (tooLarge) fail(413, "BODY_TOO_LARGE", "The request body is too large.");

    try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            fail(400, "INVALID_JSON", "The JSON body must be an object.");
        }
        return parsed;
    } catch (error) {
        if (error instanceof HttpError) throw error;
        fail(400, "INVALID_JSON", "The request body contains invalid JSON.");
    }
}

function requireString(value, field, min, max, { trim = true } = {}) {
    if (typeof value !== "string") fail(400, "VALIDATION_ERROR", field + " must be text.");
    const result = trim ? value.trim() : value;
    if (result.length < min || result.length > max) {
        fail(400, "VALIDATION_ERROR", field + " must be between " + min + " and " + max + " characters.");
    }
    if (/[\u0000-\u001f\u007f]/.test(result)) {
        fail(400, "VALIDATION_ERROR", field + " contains unsupported characters.");
    }
    return result;
}

function normalizeEmail(value) {
    const email = requireString(value, "Email", 3, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        fail(400, "VALIDATION_ERROR", "Enter a valid email address.");
    }
    return email;
}

function validateSignup(body) {
    const name = requireString(body.name, "Name", 2, 60);
    const email = normalizeEmail(body.email);
    if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) {
        fail(400, "VALIDATION_ERROR", "Password must be between 8 and 128 characters.");
    }
    return { name, email, password: body.password };
}

function validateAdminProfileChanges(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        fail(400, "VALIDATION_ERROR", "Provide a profile object to update.");
    }
    const keys = Object.keys(body);
    const allowed = new Set(["name", "email"]);
    if (!keys.length || keys.some((key) => !allowed.has(key))) {
        fail(400, "VALIDATION_ERROR", "Provide a name or email address to update.");
    }
    const changes = {};
    if (Object.hasOwn(body, "name")) changes.name = requireString(body.name, "Name", 2, 60);
    if (Object.hasOwn(body, "email")) changes.email = normalizeEmail(body.email);
    return changes;
}

function validatePlannerList(value, field, allowedValues, maxItems) {
    if (!Array.isArray(value) || value.length > maxItems) {
        fail(400, "VALIDATION_ERROR", `${field} must be a list of at most ${maxItems} supported values.`);
    }
    const values = value.map((item) => {
        if (typeof item !== "string" || !allowedValues.has(item)) {
            fail(400, "VALIDATION_ERROR", `${field} contains an unsupported value.`);
        }
        return item;
    });
    if (new Set(values).size !== values.length) {
        fail(400, "VALIDATION_ERROR", `${field} cannot contain duplicate values.`);
    }
    return values;
}

function parseStoredStringList(value) {
    const parsed = JSON.parse(value || "[]");
    if (!Array.isArray(parsed)) throw new Error("Stored fitness profile list is invalid.");
    return parsed;
}

function validateFitnessProfile(body, existingRow) {
    const keys = Object.keys(body);
    if (!keys.length || keys.some((key) => !FITNESS_PROFILE_FIELDS.has(key))) {
        fail(400, "VALIDATION_ERROR", "Provide supported fitness profile fields only.");
    }

    const existing = existingRow ? {
        fitnessGoal: existingRow.fitness_goal,
        experienceLevel: existingRow.experience_level,
        equipment: parseStoredStringList(existingRow.equipment),
        equipmentCustom: existingRow.equipment_custom,
        workoutDays: Number(existingRow.workout_days),
        durationMinutes: Number(existingRow.duration_minutes),
        preferredExerciseIds: parseStoredStringList(existingRow.preferred_exercise_ids),
        avoidedExerciseIds: parseStoredStringList(existingRow.avoided_exercise_ids),
        setting: existingRow.setting
    } : {};
    const value = (field, fallback) => Object.hasOwn(body, field) ? body[field] : (existing ? existing[field] : fallback);

    const fitnessGoal = value("fitnessGoal");
    if (typeof fitnessGoal !== "string" || !FITNESS_GOALS.has(fitnessGoal)) {
        fail(400, "VALIDATION_ERROR", "Choose a supported fitness goal.");
    }
    const experienceLevel = value("experienceLevel");
    if (typeof experienceLevel !== "string" || !EXPERIENCE_LEVELS.has(experienceLevel)) {
        fail(400, "VALIDATION_ERROR", "Choose a supported experience level.");
    }

    const equipment = validatePlannerList(value("equipment", []), "Equipment", PLANNER_EQUIPMENT, PLANNER_EQUIPMENT.size);
    const equipmentCustom = requireString(value("equipmentCustom", ""), "Custom equipment", 0, 80);
    const workoutDays = value("workoutDays");
    if (!Number.isInteger(workoutDays) || workoutDays < 2 || workoutDays > 6) {
        fail(400, "VALIDATION_ERROR", "Workout days must be a whole number from 2 to 6.");
    }
    const durationMinutes = value("durationMinutes");
    if (![15, 30, 45, 60, 90].includes(durationMinutes)) {
        fail(400, "VALIDATION_ERROR", "Workout duration must be 15, 30, 45, 60, or 90 minutes.");
    }

    const preferredExerciseIds = validatePlannerList(
        value("preferredExerciseIds", []), "Preferred exercises", LIBRARY_EXERCISE_IDS, LIBRARY_EXERCISE_IDS.size
    );
    const avoidedExerciseIds = validatePlannerList(
        value("avoidedExerciseIds", []), "Avoided exercises", LIBRARY_EXERCISE_IDS, LIBRARY_EXERCISE_IDS.size
    );
    if (preferredExerciseIds.some((id) => avoidedExerciseIds.includes(id))) {
        fail(400, "VALIDATION_ERROR", "An exercise cannot be both preferred and avoided.");
    }

    const setting = value("setting", "");
    if (!new Set(["", "home", "gym"]).has(setting)) {
        fail(400, "VALIDATION_ERROR", "Setting must be home, gym, or empty.");
    }

    return {
        fitnessGoal, experienceLevel, equipment, equipmentCustom, workoutDays,
        durationMinutes, preferredExerciseIds, avoidedExerciseIds, setting
    };
}

function mapFitnessProfile(row) {
    if (!row) return null;
    return {
        userId: row.user_id,
        fitnessGoal: row.fitness_goal,
        experienceLevel: row.experience_level,
        equipment: parseStoredStringList(row.equipment),
        equipmentCustom: row.equipment_custom,
        workoutDays: Number(row.workout_days),
        durationMinutes: Number(row.duration_minutes),
        preferredExerciseIds: parseStoredStringList(row.preferred_exercise_ids),
        avoidedExerciseIds: parseStoredStringList(row.avoided_exercise_ids),
        setting: row.setting,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

const FITNESS_PROFILE_SQL = `SELECT user_id, fitness_goal, experience_level, equipment, equipment_custom,
    workout_days, duration_minutes, preferred_exercise_ids, avoided_exercise_ids, setting, created_at, updated_at
    FROM user_fitness_profiles WHERE user_id = ?`;

const PLAN_STATUSES = new Set(["draft", "active", "archived"]);
const PLAN_INPUT_FIELDS = new Set([
    "name", "fitnessGoal", "experienceLevel", "status", "notes", "startDate", "days"
]);
const PLAN_DAY_FIELDS = new Set(["dayOfWeek", "isRestDay", "title", "sortOrder", "exercises"]);
const PLAN_EXERCISE_FIELDS = new Set([
    "exerciseId", "sortOrder", "sets", "reps", "durationSeconds", "restSeconds", "notes"
]);
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function currentWeekStartDate() {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - date.getUTCDay());
    return date.toISOString().slice(0, 10);
}

function validatePlanStartDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        fail(400, "VALIDATION_ERROR", "Start date must use YYYY-MM-DD format.");
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || date.getUTCDay() !== 0) {
        fail(400, "VALIDATION_ERROR", "Start date must be a valid Sunday at the beginning of the plan week.");
    }
    return value;
}

function planEndDate(startDate) {
    const date = new Date(`${startDate}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + 6);
    return date.toISOString().slice(0, 10);
}

function validatePlanExercise(value, index) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((key) => !PLAN_EXERCISE_FIELDS.has(key))) {
        fail(400, "VALIDATION_ERROR", "Each planned exercise must contain supported fields only.");
    }
    if (typeof value.exerciseId !== "string" || !LIBRARY_EXERCISE_IDS.has(value.exerciseId)) {
        fail(400, "VALIDATION_ERROR", "Choose a supported exercise from the exercise library.");
    }
    const sortOrder = value.sortOrder === undefined ? index : value.sortOrder;
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100) {
        fail(400, "VALIDATION_ERROR", "Exercise order must be a whole number from 0 to 100.");
    }
    if (!Number.isInteger(value.sets) || value.sets < 1 || value.sets > 20) {
        fail(400, "VALIDATION_ERROR", "Sets must be a whole number from 1 to 20.");
    }
    const reps = value.reps === undefined ? null : value.reps;
    if (reps !== null && (!Number.isInteger(reps) || reps < 1 || reps > 100)) {
        fail(400, "VALIDATION_ERROR", "Reps must be null or a whole number from 1 to 100.");
    }
    const durationSeconds = value.durationSeconds === undefined ? null : value.durationSeconds;
    if (durationSeconds !== null && (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 7200)) {
        fail(400, "VALIDATION_ERROR", "Duration must be null or a whole number from 1 to 7200 seconds.");
    }
    if (reps === null && durationSeconds === null) {
        fail(400, "VALIDATION_ERROR", "Each exercise needs reps, duration, or both.");
    }
    const restSeconds = value.restSeconds === undefined ? 60 : value.restSeconds;
    if (!Number.isInteger(restSeconds) || restSeconds < 0 || restSeconds > 600) {
        fail(400, "VALIDATION_ERROR", "Rest must be a whole number from 0 to 600 seconds.");
    }
    return {
        exerciseId: value.exerciseId,
        sortOrder,
        sets: value.sets,
        reps,
        durationSeconds,
        restSeconds,
        notes: value.notes === undefined ? "" : requireString(value.notes, "Exercise notes", 0, 200)
    };
}

function validatePlanDays(days) {
    if (!Array.isArray(days) || days.length !== 7) {
        fail(400, "VALIDATION_ERROR", "A weekly plan must contain exactly seven weekday entries.");
    }
    const seenDays = new Set();
    const seenDayOrder = new Set();
    const validatedDays = days.map((day) => {
        if (!day || typeof day !== "object" || Array.isArray(day) ||
            Object.keys(day).some((key) => !PLAN_DAY_FIELDS.has(key))) {
            fail(400, "VALIDATION_ERROR", "Each weekday must contain supported fields only.");
        }
        if (!Number.isInteger(day.dayOfWeek) || day.dayOfWeek < 0 || day.dayOfWeek > 6 || seenDays.has(day.dayOfWeek)) {
            fail(400, "VALIDATION_ERROR", "Weekdays must include each day number from 0 (Sunday) to 6 (Saturday) exactly once.");
        }
        seenDays.add(day.dayOfWeek);
        if (typeof day.isRestDay !== "boolean") {
            fail(400, "VALIDATION_ERROR", "Each weekday must specify whether it is a rest day.");
        }
        const sortOrder = day.sortOrder === undefined ? day.dayOfWeek : day.sortOrder;
        if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 6 || seenDayOrder.has(sortOrder)) {
            fail(400, "VALIDATION_ERROR", "Weekday order must be a unique whole number from 0 to 6.");
        }
        seenDayOrder.add(sortOrder);
        let exercises;
        if (day.exercises === undefined && day.isRestDay) exercises = [];
        else if (Array.isArray(day.exercises)) exercises = day.exercises;
        else fail(400, "VALIDATION_ERROR", "Each weekday must contain an exercises list.");
        if (exercises.length > 101) {
            fail(400, "VALIDATION_ERROR", "A weekday can contain at most 101 exercises.");
        }
        if (day.isRestDay && exercises.length !== 0) {
            fail(400, "VALIDATION_ERROR", "Rest days cannot contain exercises.");
        }
        if (!day.isRestDay && exercises.length === 0) {
            fail(400, "VALIDATION_ERROR", "Workout days must contain at least one exercise.");
        }
        const validatedExercises = exercises.map(validatePlanExercise);
        if (new Set(validatedExercises.map(({ sortOrder: order }) => order)).size !== validatedExercises.length) {
            fail(400, "VALIDATION_ERROR", "Exercise order values must be unique within each weekday.");
        }
        return {
            dayOfWeek: day.dayOfWeek,
            isRestDay: day.isRestDay,
            title: day.title === undefined ? "" : requireString(day.title, "Weekday title", 0, 40),
            sortOrder,
            exercises: validatedExercises
        };
    });
    if (seenDays.size !== 7) fail(400, "VALIDATION_ERROR", "A weekly plan must include every weekday exactly once.");
    return validatedDays.sort((first, second) => first.dayOfWeek - second.dayOfWeek);
}

function validatePlanValues(body, existingPlan = null, existingDays = null) {
    const keys = Object.keys(body);
    if (!keys.length || keys.some((key) => !PLAN_INPUT_FIELDS.has(key))) {
        fail(400, "VALIDATION_ERROR", "Provide supported plan fields only.");
    }
    const value = (field, fallback) => Object.hasOwn(body, field) ? body[field] : (existingPlan ? existingPlan[field] : fallback);
    const startDate = validatePlanStartDate(value("startDate", currentWeekStartDate()));
    const fitnessGoal = value("fitnessGoal", null);
    if (fitnessGoal !== null && (typeof fitnessGoal !== "string" || !FITNESS_GOALS.has(fitnessGoal))) {
        fail(400, "VALIDATION_ERROR", "Choose a supported fitness goal or null.");
    }
    const experienceLevel = value("experienceLevel", null);
    if (experienceLevel !== null && (typeof experienceLevel !== "string" || !EXPERIENCE_LEVELS.has(experienceLevel))) {
        fail(400, "VALIDATION_ERROR", "Choose a supported experience level or null.");
    }
    const status = value("status", "draft");
    if (typeof status !== "string" || !PLAN_STATUSES.has(status)) {
        fail(400, "VALIDATION_ERROR", "Plan status must be draft, active, or archived.");
    }
    const name = value("name", `Week of ${startDate}`);
    const cleanName = requireString(name, "Plan name", 1, 80);
    const notes = requireString(value("notes", ""), "Plan notes", 0, 400);
    const daysInput = Object.hasOwn(body, "days") ? body.days : existingDays;
    if (daysInput === null) fail(400, "VALIDATION_ERROR", "A weekly plan must contain seven weekday entries.");
    const days = validatePlanDays(daysInput);
    return { name: cleanName, fitnessGoal, experienceLevel, status, notes, startDate, endDate: planEndDate(startDate), days };
}

function mapPlanRow(row) {
    return {
        id: row.id,
        userId: row.user_id,
        name: row.name,
        fitnessGoal: row.fitness_goal,
        experienceLevel: row.experience_level,
        creationMethod: row.creation_method,
        startDate: row.start_date,
        endDate: row.end_date,
        status: row.status,
        notes: row.notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

async function readPlan(db, userId, planId, { includeCompletions = false } = {}) {
    const row = await db.prepare("SELECT * FROM exercise_plans WHERE id = ? AND user_id = ?").get(planId, userId);
    if (!row) return null;
    const days = await db.prepare(`SELECT * FROM planned_workout_days
        WHERE plan_id = ? AND user_id = ? ORDER BY day_of_week`).all(planId, userId);
    const exercises = await db.prepare(`SELECT * FROM planned_exercises
        WHERE plan_id = ? AND user_id = ? ORDER BY day_id, sort_order`).all(planId, userId);
    const completions = includeCompletions
        ? await db.prepare(`SELECT id, planned_exercise_id, source, workout_id, completed_at
            FROM exercise_completions WHERE user_id = ? AND plan_id = ?`).all(userId, planId)
        : [];
    const completionsByExercise = new Map(completions.map((completion) => [completion.planned_exercise_id, {
        id: completion.id,
        source: completion.source,
        workoutId: completion.workout_id,
        completedAt: completion.completed_at
    }]));
    const exercisesByDay = new Map(days.map((day) => [day.id, []]));
    for (const exercise of exercises) exercisesByDay.get(exercise.day_id)?.push({
        id: exercise.id,
        exerciseId: exercise.exercise_id,
        sortOrder: Number(exercise.sort_order),
        sets: Number(exercise.sets),
        reps: exercise.reps === null ? null : Number(exercise.reps),
        durationSeconds: exercise.duration_seconds === null ? null : Number(exercise.duration_seconds),
        restSeconds: Number(exercise.rest_seconds),
        notes: exercise.notes,
        ...(includeCompletions ? { completion: completionsByExercise.get(exercise.id) || null } : {})
    });
    return {
        ...mapPlanRow(row),
        days: days.map((day) => ({
            id: day.id,
            dayOfWeek: Number(day.day_of_week),
            dayName: WEEKDAY_NAMES[Number(day.day_of_week)],
            isRestDay: Number(day.is_rest_day) === 1,
            title: day.title,
            sortOrder: Number(day.sort_order),
            exercises: exercisesByDay.get(day.id) || []
        }))
    };
}

function daysForPlanValidation(plan) {
    return plan.days.map((day) => ({
        dayOfWeek: day.dayOfWeek,
        isRestDay: day.isRestDay,
        title: day.title,
        sortOrder: day.sortOrder,
        exercises: day.exercises.map(({ exerciseId, sortOrder, sets, reps, durationSeconds, restSeconds, notes }) => ({
            exerciseId, sortOrder, sets, reps, durationSeconds, restSeconds, notes
        }))
    }));
}

async function insertPlanDays(db, userId, planId, days) {
    for (const day of days) {
        const dayId = crypto.randomUUID();
        await db.prepare(`INSERT INTO planned_workout_days
            (id, plan_id, user_id, day_of_week, is_rest_day, title, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
            dayId, planId, userId, day.dayOfWeek, day.isRestDay ? 1 : 0, day.title, day.sortOrder
        );
        for (const exercise of day.exercises) {
            await db.prepare(`INSERT INTO planned_exercises
                (id, day_id, plan_id, user_id, exercise_id, sort_order, sets, reps, duration_seconds, rest_seconds, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                crypto.randomUUID(), dayId, planId, userId, exercise.exerciseId, exercise.sortOrder,
                exercise.sets, exercise.reps, exercise.durationSeconds, exercise.restSeconds, exercise.notes
            );
        }
    }
}

function validateCompletionBody(body) {
    const allowed = new Set(["source", "workoutId", "workout_id"]);
    const keys = Object.keys(body);
    if (!keys.length || keys.some((key) => !allowed.has(key))) {
        fail(400, "VALIDATION_ERROR", "Provide a supported completion source and optional workout ID only.");
    }
    if (typeof body.source !== "string" || !["manual", "analyzer"].includes(body.source)) {
        fail(400, "VALIDATION_ERROR", "Completion source must be manual or analyzer.");
    }
    if (Object.hasOwn(body, "workoutId") && Object.hasOwn(body, "workout_id")) {
        fail(400, "VALIDATION_ERROR", "Provide the workout ID only once.");
    }
    const hasWorkoutId = Object.hasOwn(body, "workoutId") || Object.hasOwn(body, "workout_id");
    const workoutId = Object.hasOwn(body, "workoutId") ? body.workoutId : body.workout_id;
    return {
        source: body.source,
        workoutId: hasWorkoutId ? requireString(workoutId, "Workout ID", 1, 100) : null
    };
}

function mapCompletion(row) {
    return {
        id: row.id,
        userId: row.user_id,
        planId: row.plan_id,
        plannedExerciseId: row.planned_exercise_id,
        exerciseId: row.exercise_id,
        workoutId: row.workout_id,
        source: row.source,
        completedAt: row.completed_at
    };
}

async function ownedPlannedExercise(db, userId, planId, plannedExerciseId) {
    return db.prepare(`SELECT pe.id, pe.exercise_id FROM planned_exercises AS pe
        INNER JOIN exercise_plans AS p ON p.id = pe.plan_id AND p.user_id = pe.user_id
        WHERE p.id = ? AND p.user_id = ? AND pe.id = ? AND pe.plan_id = ?`)
        .get(planId, userId, plannedExerciseId, planId);
}

function validateNumber(value, field, min, max) {
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
        fail(400, "VALIDATION_ERROR", field + " must be a number between " + min + " and " + max + ".");
    }
    return value;
}

const REP_METRICS = {
    formScore: [0, 100],
    rangeOfMotion: [0, 360],
    duration: [0, 3600],
    confidence: [0, 100],
    depthScore: [0, 100],
    hipScore: [0, 100],
    torsoScore: [0, 100],
    bottomStabilityScore: [0, 100],
    kneeAngle: [-360, 360],
    hipAngle: [-360, 360],
    torsoAngle: [-360, 360],
    elbowStabilityScore: [0, 100],
    romScore: [0, 100],
    tempoScore: [0, 100],
    topAngle: [-360, 360],
    bottomAngle: [-360, 360]
};

const REP_DETAIL_RANGES = {
    "push-up": {
        topElbowAngle: [0, 180], bottomElbowAngle: [0, 180], bottomShoulderAngle: [0, 180],
        elbowAngleRange: [0, 180], meanBodyLineDeviation: [0, 2], maxBodyLineDeviation: [0, 2],
        descentDurationSeconds: [0, 3600], ascentDurationSeconds: [0, 3600], trackingConfidence: [0, 100]
    },
    lunge: {
        frontKneeAngleAtStart: [0, 180], frontKneeAngleAtBottom: [0, 180], rearKneeAngleAtBottom: [0, 180],
        hipAngleMinimum: [0, 180], hipAngleMaximum: [0, 180], torsoInclinationAtStart: [0, 90],
        torsoInclinationAtBottom: [0, 90], torsoInclinationChange: [0, 90], descentDurationSeconds: [0, 3600],
        ascentDurationSeconds: [0, 3600], trackingConfidence: [0, 100]
    },
    deadlift: {
        startHipAngle: [0, 180], lockoutHipAngle: [0, 180], minimumHipAngle: [0, 180], maximumHipAngle: [0, 180],
        startKneeAngle: [0, 180], minimumKneeAngle: [0, 180], maximumKneeAngle: [0, 180], torsoInclinationAtStart: [0, 90],
        torsoInclinationAtLockout: [0, 90], torsoInclinationChange: [0, 90], liftingDurationSeconds: [0, 3600],
        loweringDurationSeconds: [0, 3600], pauseDurationSeconds: [0, 3600], trackingConfidence: [0, 100]
    },
    "shoulder-press": {
        leftBottomElbowAngle: [0, 180], rightBottomElbowAngle: [0, 180], leftTopElbowAngle: [0, 180],
        rightTopElbowAngle: [0, 180], leftShoulderAngleAtTop: [0, 180], rightShoulderAngleAtTop: [0, 180],
        leftArmElevationMax: [-90, 90], rightArmElevationMax: [-90, 90], topElbowAngleDifference: [0, 180],
        armElevationDifference: [0, 180], pressingDurationSeconds: [0, 3600], loweringDurationSeconds: [0, 3600],
        trackingConfidence: [0, 100]
    }
};

const WORKOUT_DETAIL_RANGES = {
    sessionSeconds: [0, 86400], completedReps: [0, 1000],
    meanElbowAngleRange: [0, 180], meanBodyLineDeviation: [0, 2], meanTrackingConfidence: [0, 100],
    leftReps: [0, 1000], rightReps: [0, 1000], meanFrontKneeAngle: [0, 180], meanHipAngle: [0, 180],
    meanTorsoInclinationChange: [0, 90], meanHipAngleRange: [0, 180], meanKneeAngleRange: [0, 180],
    meanLiftingDuration: [0, 3600], meanLoweringDuration: [0, 3600], meanPauseDuration: [0, 3600], meanLeftTopElbowAngle: [0, 180],
    meanRightTopElbowAngle: [0, 180], meanTopElbowAngleDifference: [0, 180], meanArmElevationDifference: [0, 180], meanPressingDuration: [0, 3600],
    validHoldSeconds: [0, 86400], bestHoldSeconds: [0, 86400], trackingInterruptions: [0, 100000],
    alignmentObservations: [0, 1000000], alignedObservations: [0, 1000000], maxBodyLineDeviation: [0, 2]
};

function validateMeasurementObject(value, field, ranges, integerFields = new Set()) {
    if (value === undefined) return {};
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 32) {
        fail(400, "VALIDATION_ERROR", `${field} must be a small object of known numeric measurements.`);
    }
    const clean = {};
    for (const [key, item] of Object.entries(value)) {
        const range = ranges[key];
        if (!range) fail(400, "VALIDATION_ERROR", `Unsupported ${field} measurement: ${key}.`);
        clean[key] = validateNumber(item, `${field}.${key}`, ...range);
        if (clean[key] !== null && integerFields.has(key) && !Number.isInteger(clean[key])) {
            fail(400, "VALIDATION_ERROR", `${field}.${key} must be a whole number.`);
        }
    }
    return clean;
}

const INTEGER_WORKOUT_DETAIL_FIELDS = new Set([
    "completedReps", "leftReps", "rightReps", "trackingInterruptions", "alignmentObservations", "alignedObservations"
]);

const CLASSIFICATION_STATUSES = new Set([
    "candidate-needs-confirmation", "ambiguous", "multiple-exercises-detected",
    "poor-quality-video", "insufficient-body-visibility", "insufficient-input", "unknown-exercise", "manual-selection"
]);

function validateClassificationMetadata(value, exercise) {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 8) {
        fail(400, "VALIDATION_ERROR", "Classification metadata must be a small object.");
    }
    const allowed = new Set(["status", "method", "predictedExercise", "confirmedExercise", "confidence", "calibrated", "manuallyCorrected"]);
    if (Object.keys(value).some((key) => !allowed.has(key))) {
        fail(400, "VALIDATION_ERROR", "Classification metadata contains an unsupported field.");
    }
    if (!CLASSIFICATION_STATUSES.has(value.status)) {
        fail(400, "VALIDATION_ERROR", "Classification status is not supported.");
    }
    if (!["temporal-pose-rules-v1", "manual-selection"].includes(value.method)) {
        fail(400, "VALIDATION_ERROR", "Classification method is not supported.");
    }
    if (value.predictedExercise !== null && value.predictedExercise !== undefined && !EXERCISE_IDS.has(value.predictedExercise)) {
        fail(400, "VALIDATION_ERROR", "Predicted exercise is not supported.");
    }
    if (!EXERCISE_IDS.has(value.confirmedExercise) || value.confirmedExercise !== exercise) {
        fail(400, "VALIDATION_ERROR", "Confirmed exercise must match the saved workout.");
    }
    if (value.confidence !== null && value.confidence !== undefined) {
        fail(400, "VALIDATION_ERROR", "This experimental classifier cannot save an uncalibrated confidence value.");
    }
    if (value.calibrated !== false || typeof value.manuallyCorrected !== "boolean") {
        fail(400, "VALIDATION_ERROR", "Experimental classification must be marked uncalibrated with a correction flag.");
    }
    return {
        status: value.status,
        method: value.method,
        predictedExercise: value.predictedExercise || null,
        confirmedExercise: value.confirmedExercise,
        confidence: null,
        calibrated: false,
        manuallyCorrected: value.manuallyCorrected
    };
}

function validateRep(rep, index, exercise) {
    if (!rep || typeof rep !== "object" || Array.isArray(rep)) {
        fail(400, "VALIDATION_ERROR", "Each rep must be an object.");
    }
    const repNumber = rep.repNumber === undefined ? index + 1 : rep.repNumber;
    if (!Number.isInteger(repNumber) || repNumber < 1 || repNumber > 1000) {
        fail(400, "VALIDATION_ERROR", "Rep number must be an integer between 1 and 1000.");
    }

    const clean = { repNumber };
    for (const [field, [min, max]] of Object.entries(REP_METRICS)) {
        if (Object.hasOwn(rep, field)) {
            clean[field] = validateNumber(rep[field], field, min, max);
        }
    }
    if (Object.hasOwn(rep, "side")) {
        clean.side = rep.side === null ? null : requireString(rep.side, "Side", 1, 20);
    }
    clean.metrics = validateMeasurementObject(rep.metrics, "Rep measurements", REP_DETAIL_RANGES[exercise] || {});
    if (Object.hasOwn(rep, "feedback")) {
        if (!Array.isArray(rep.feedback) || rep.feedback.length > 10) {
            fail(400, "VALIDATION_ERROR", "Rep feedback must be a list of at most 10 messages.");
        }
        clean.feedback = rep.feedback.map((item) => requireString(item, "Feedback", 1, 240));
    }
    return clean;
}

function validateWorkout(body) {
    const allowed = new Set([
        "exercise", "formScore", "repCount", "rangeOfMotion", "tempo", "durationSeconds", "bestHoldSeconds", "details", "reps", "title", "notes"
    ]);
    for (const key of Object.keys(body)) {
        if (!allowed.has(key)) fail(400, "VALIDATION_ERROR", "Unsupported workout field: " + key + ".");
    }
    if (!EXERCISE_IDS.has(body.exercise)) {
        fail(400, "VALIDATION_ERROR", "Choose one of the supported exercises.");
    }
    if (body.reps !== undefined && (!Array.isArray(body.reps) || body.reps.length > 1000)) {
        fail(400, "VALIDATION_ERROR", "Reps must be a list of at most 1000 items.");
    }
    const reps = (body.reps || []).map((rep, index) => validateRep(rep, index, body.exercise));
    const repCount = body.repCount === undefined ? reps.length : body.repCount;
    if (!Number.isInteger(repCount) || repCount < 0 || repCount > 1000) {
        fail(400, "VALIDATION_ERROR", "Rep count must be an integer between 0 and 1000.");
    }
    const formScore = body.formScore === undefined
        ? null : validateNumber(body.formScore, "Form score", 0, 100);
    const rangeOfMotion = body.rangeOfMotion === undefined
        ? null : validateNumber(body.rangeOfMotion, "Range of motion", 0, 360);
    const tempo = body.tempo === undefined
        ? null : validateNumber(body.tempo, "Tempo", 0, 3600);
    const durationSeconds = body.durationSeconds === undefined
        ? null : validateNumber(body.durationSeconds, "Duration", 0, 86400);
    const bestHoldSeconds = body.bestHoldSeconds === undefined
        ? null : validateNumber(body.bestHoldSeconds, "Best hold duration", 0, 86400);
    const detailsInput = body.details === undefined ? {} : body.details;
    if (!detailsInput || typeof detailsInput !== "object" || Array.isArray(detailsInput)) {
        fail(400, "VALIDATION_ERROR", "Workout details must be an object.");
    }
    const { classification: classificationInput, cameraViewStatus, ...measurementInput } = detailsInput;
    const details = validateMeasurementObject(measurementInput, "Workout measurements", WORKOUT_DETAIL_RANGES, INTEGER_WORKOUT_DETAIL_FIELDS);
    if (cameraViewStatus !== undefined) {
        const allowedViewStatuses = new Set(["side-profile-likely", "front-or-diagonal-possible", "view-unclear", "view-unavailable"]);
        if (body.exercise !== "deadlift" || !allowedViewStatuses.has(cameraViewStatus)) {
            fail(400, "VALIDATION_ERROR", "Camera-view status is supported only for Deadlift and must be a recognized advisory.");
        }
        details.cameraViewStatus = cameraViewStatus;
    }
    const classification = validateClassificationMetadata(classificationInput, body.exercise);
    if (classification) details.classification = classification;
    if (body.reps !== undefined && repCount !== reps.length) {
        fail(400, "VALIDATION_ERROR", "Rep count must match the number of saved rep measurements.");
    }
    if (body.exercise === "plank" && (repCount !== 0 || reps.length !== 0)) {
        fail(400, "VALIDATION_ERROR", "Plank sessions store duration and cannot contain repetitions.");
    }
    if (bestHoldSeconds !== null && durationSeconds !== null && bestHoldSeconds > durationSeconds) {
        fail(400, "VALIDATION_ERROR", "Best hold duration cannot exceed the session's valid hold duration.");
    }
    if (body.exercise === "plank") {
        if (details.validHoldSeconds != null && durationSeconds != null && details.validHoldSeconds > durationSeconds) {
            fail(400, "VALIDATION_ERROR", "Valid hold duration cannot exceed the session duration.");
        }
        if (details.bestHoldSeconds != null && details.validHoldSeconds != null && details.bestHoldSeconds > details.validHoldSeconds) {
            fail(400, "VALIDATION_ERROR", "Best hold duration cannot exceed total valid hold duration.");
        }
    }

    return {
        exercise: body.exercise,
        formScore,
        repCount,
        rangeOfMotion,
        tempo,
        durationSeconds,
        bestHoldSeconds,
        details,
        reps,
        title: body.title === undefined ? "" : requireString(body.title, "Title", 0, 60),
        notes: body.notes === undefined ? "" : requireString(body.notes, "Notes", 0, 400)
    };
}

function validateWorkoutChanges(body) {
    const keys = Object.keys(body);
    if (!keys.length || keys.some((key) => key !== "title" && key !== "notes")) {
        fail(400, "VALIDATION_ERROR", "Only title and notes can be edited.");
    }
    const changes = {};
    if (Object.hasOwn(body, "title")) changes.title = requireString(body.title, "Title", 0, 60);
    if (Object.hasOwn(body, "notes")) changes.notes = requireString(body.notes, "Notes", 0, 400);
    return changes;
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
    return {
        hash: crypto.pbkdf2Sync(password, salt, PASSWORD_ITERATIONS, 32, "sha256").toString("hex"),
        salt: salt.toString("hex")
    };
}

function passwordMatches(password, saltHex, expectedHex) {
    const salt = Buffer.from(saltHex, "hex");
    const actual = Buffer.from(hashPassword(password, salt).hash, "hex");
    const expected = Buffer.from(expectedHex, "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function publicUser(db, id) {
    const row = await db.prepare(PUBLIC_USER_SQL).get(id);
    if (!row) return null;
    return { ...row, createdAt: row.createdAt };
}

function mapRepRow(item) {
    return {
        repNumber: item.rep_number,
        formScore: item.form_score,
        rangeOfMotion: item.range_of_motion,
        duration: item.duration,
        confidence: item.confidence,
        side: item.side,
        depthScore: item.depth_score,
        hipScore: item.hip_score,
        torsoScore: item.torso_score,
        bottomStabilityScore: item.bottom_stability_score,
        kneeAngle: item.knee_angle,
        hipAngle: item.hip_angle,
        torsoAngle: item.torso_angle,
        elbowStabilityScore: item.elbow_stability_score,
        romScore: item.rom_score,
        tempoScore: item.tempo_score,
        topAngle: item.top_angle,
        bottomAngle: item.bottom_angle,
        metrics: JSON.parse(item.metrics_json || "{}"),
        feedback: JSON.parse(item.feedback_json)
    };
}

function mapWorkoutRow(row, repRows) {
    return {
        id: row.id,
        userId: row.user_id || null,
        date: row.date,
        title: row.title,
        notes: row.notes,
        exercise: row.exercise,
        formScore: row.form_score,
        repCount: row.rep_count,
        rangeOfMotion: row.range_of_motion,
        tempo: row.tempo,
        durationSeconds: row.duration_seconds ?? null,
        bestHoldSeconds: row.best_hold_seconds ?? null,
        details: JSON.parse(row.details_json || "{}"),
        reps: repRows.map(mapRepRow)
    };
}

async function mapWorkout(db, row) {
    if (!row) return null;
    const repRows = await db.prepare(
        "SELECT * FROM workout_reps WHERE workout_id = ? ORDER BY rep_number"
    ).all(row.id);
    return mapWorkoutRow(row, repRows);
}

async function mapWorkoutRows(db, rows) {
    const repsByWorkout = new Map(rows.map((row) => [row.id, []]));
    for (let offset = 0; offset < rows.length; offset += 500) {
        const chunk = rows.slice(offset, offset + 500);
        const ids = chunk.map((row) => row.id);
        const placeholders = ids.map(() => "?").join(", ");
        const repRows = await db.prepare(
            `SELECT * FROM workout_reps WHERE workout_id IN (${placeholders}) ORDER BY workout_id, rep_number`
        ).all(...ids);
        for (const rep of repRows) repsByWorkout.get(rep.workout_id)?.push(rep);
    }
    return rows.map((row) => mapWorkoutRow(row, repsByWorkout.get(row.id) || []));
}

async function insertWorkout(db, owner, data, options = {}) {
    if (options.legacyId) {
        const existing = owner.userId
            ? await db.prepare("SELECT * FROM workouts WHERE user_id = ? AND legacy_id = ?")
                .get(owner.userId, options.legacyId)
            : await db.prepare("SELECT * FROM workouts WHERE guest_id = ? AND legacy_id = ?")
                .get(owner.guestId, options.legacyId);
        if (existing) return mapWorkout(db, existing);
    }
    const id = options.id || crypto.randomUUID();
    const date = options.date || new Date().toISOString();
    await db.prepare(
        "INSERT INTO workouts (id, user_id, guest_id, date, title, notes, exercise, form_score, rep_count, range_of_motion, tempo, duration_seconds, best_hold_seconds, details_json, legacy_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
        id, owner.userId, owner.guestId, date, data.title, data.notes, data.exercise,
        data.formScore, data.repCount, data.rangeOfMotion, data.tempo, data.durationSeconds, data.bestHoldSeconds,
        JSON.stringify(data.details || {}), options.legacyId || null
    );
    const insertRep = db.prepare(
        "INSERT INTO workout_reps (workout_id, rep_number, form_score, range_of_motion, duration, confidence, side, depth_score, hip_score, torso_score, bottom_stability_score, knee_angle, hip_angle, torso_angle, elbow_stability_score, rom_score, tempo_score, top_angle, bottom_angle, feedback_json, metrics_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const rep of data.reps) {
        await insertRep.run(
            id,
            rep.repNumber,
            rep.formScore ?? null,
            rep.rangeOfMotion ?? null,
            rep.duration ?? null,
            rep.confidence ?? null,
            rep.side ?? null,
            rep.depthScore ?? null,
            rep.hipScore ?? null,
            rep.torsoScore ?? null,
            rep.bottomStabilityScore ?? null,
            rep.kneeAngle ?? null,
            rep.hipAngle ?? null,
            rep.torsoAngle ?? null,
            rep.elbowStabilityScore ?? null,
            rep.romScore ?? null,
            rep.tempoScore ?? null,
            rep.topAngle ?? null,
            rep.bottomAngle ?? null,
            JSON.stringify(rep.feedback || []),
            JSON.stringify(rep.metrics || {})
        );
    }
    return mapWorkout(db, await db.prepare("SELECT * FROM workouts WHERE id = ?").get(id));
}

async function ownedWorkout(db, owner, id) {
    const row = owner.userId
        ? await db.prepare("SELECT * FROM workouts WHERE id = ? AND user_id = ?").get(id, owner.userId)
        : await db.prepare("SELECT * FROM workouts WHERE id = ? AND guest_id = ?").get(id, owner.guestId);
    return mapWorkout(db, row);
}

async function getWorkoutList(db, owner) {
    const rows = owner.userId
        ? await db.prepare("SELECT * FROM workouts WHERE user_id = ? ORDER BY date DESC").all(owner.userId)
        : await db.prepare("SELECT * FROM workouts WHERE guest_id = ? ORDER BY date DESC").all(owner.guestId);
    return Promise.all(rows.map((row) => mapWorkout(db, row)));
}

async function removeOwnedWorkout(db, owner, id) {
    const result = owner.userId
        ? await db.prepare("DELETE FROM workouts WHERE id = ? AND user_id = ?").run(id, owner.userId)
        : await db.prepare("DELETE FROM workouts WHERE id = ? AND guest_id = ?").run(id, owner.guestId);
    return result.changes > 0;
}

async function updateOwnedWorkout(db, owner, id, changes) {
    const existing = await ownedWorkout(db, owner, id);
    if (!existing) return null;
    const title = Object.hasOwn(changes, "title") ? changes.title : existing.title;
    const notes = Object.hasOwn(changes, "notes") ? changes.notes : existing.notes;
    const result = owner.userId
        ? await db.prepare("UPDATE workouts SET title = ?, notes = ? WHERE id = ? AND user_id = ?")
            .run(title, notes, id, owner.userId)
        : await db.prepare("UPDATE workouts SET title = ?, notes = ? WHERE id = ? AND guest_id = ?")
            .run(title, notes, id, owner.guestId);
    return result.changes ? ownedWorkout(db, owner, id) : null;
}

function verifyGoogleCredential(credential, fetchImpl = fetch) {
    if (typeof credential !== "string" || credential.length > 10000) {
        fail(400, "VALIDATION_ERROR", "A Google credential is required.");
    }
    return fetchImpl("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(credential))
        .then(async (response) => {
            if (!response.ok) fail(401, "GOOGLE_TOKEN_INVALID", "Google sign-in could not be verified.");
            const claims = await response.json();
            const issuerOk =
                claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
            const emailVerified = claims.email_verified === true || claims.email_verified === "true";
            if (!issuerOk || claims.aud !== GOOGLE_CLIENT_ID || Number(claims.exp) * 1000 <= Date.now() ||
                !emailVerified || !claims.email) {
                fail(401, "GOOGLE_TOKEN_INVALID", "Google sign-in could not be verified.");
            }
            return claims;
        });
}

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".woff2": "font/woff2"
};

function serveStatic(req, res, publicRoot, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        fail(400, "INVALID_PATH", "The requested path is invalid.");
    }
    const segments = decoded.split("/").filter(Boolean);
    if (segments.some((part) => part.startsWith(".") || ["server", "node_modules", "data"].includes(part))) {
        fail(404, "NOT_FOUND", "The requested page was not found.");
    }
    const relativePath = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
    const filePath = path.resolve(publicRoot, relativePath);
    const root = path.resolve(publicRoot);
    if (!filePath.startsWith(root + path.sep) && filePath !== root) {
        fail(404, "NOT_FOUND", "The requested page was not found.");
    }
    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch {
        return false;
    }
    if (!stat.isFile()) return false;
    res.writeHead(200, {
        "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Content-Length": stat.size,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    if (req.method === "HEAD") {
        res.end();
    } else {
        fs.createReadStream(filePath).pipe(res);
    }
    return true;
}

function createApp(options = {}) {
    const database = options.db || openDatabase(options.dbPath);
    const db = createDatabaseStore(database);
    const publicRoot = options.publicRoot || path.resolve(__dirname, "..");
    const googleVerifier = options.googleVerifier || ((credential) => verifyGoogleCredential(credential));
    const generatingExercisePlans = new Set();
    const generatingDietPlans = new Set();
    const configuredFrontendOrigins = options.frontendOrigin;

    async function handler(req, res) {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
        res.setHeader("X-Frame-Options", "DENY");
        // FormFit analyzes live camera frames locally in the browser. Permit this
        // same-origin app to open the camera, while keeping microphone access off.
        res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");

        try {
            await db.ready;
            const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
            if (!url.pathname.startsWith("/api/")) {
                if (serveStatic(req, res, publicRoot, url.pathname)) return;
                fail(404, "NOT_FOUND", "The requested page was not found.");
            }

            const method = req.method.toUpperCase();
            const route = url.pathname;
            applyApiCors(req, res, configuredFrontendOrigins);
            if (method === "OPTIONS") {
                sendNoContent(res);
                return;
            }
            const exactMethods = {
                "/api/health": ["GET"],
                "/api/auth/me": ["GET"],
                "/api/auth/signup": ["POST"],
                "/api/auth/login": ["POST"],
                "/api/auth/google": ["POST"],
                "/api/auth/logout": ["POST"],
                "/api/auth/profile": ["PATCH"],
                "/api/auth/account": ["DELETE"],
                "/api/planner/profile": ["GET", "PATCH"],
                "/api/plans/generate": ["POST"],
                "/api/diet/generate": ["POST"],
                "/api/diet/plans": ["GET", "POST"],
                "/api/plans": ["GET", "POST"],
                "/api/admin/users": ["GET"],
                "/api/workouts": ["GET", "POST", "DELETE"],
                "/api/workouts/import": ["POST"]
            };
            if (exactMethods[route] && !exactMethods[route].includes(method)) {
                res.setHeader("Allow", exactMethods[route].join(", "));
                fail(405, "METHOD_NOT_ALLOWED", "Use a supported method for this endpoint.");
            }

            if (route === "/api/health" && method === "GET") {
                sendJson(res, 200, { status: "ok" });
                return;
            }

            if (route === "/api/auth/me" && method === "GET") {
                const session = await findSession(req, db);
                sendJson(res, 200, { user: session?.user_id ? await publicUser(db, session.user_id) : null });
                return;
            }

            if (route === "/api/admin/users" && method === "GET") {
                await requireTeacher(req, db);
                const users = await db.prepare(
                    `SELECT u.id, u.name, u.email, u.provider, u.role, u.created_at AS "createdAt",
                        COALESCE(workout_summary.workout_count, 0) AS "workoutCount",
                        COALESCE(workout_summary.repetition_count, 0) AS "repetitionCount"
                    FROM users AS u
                    LEFT JOIN (
                        SELECT w.user_id, COUNT(DISTINCT w.id) AS workout_count,
                            COUNT(r.rep_number) AS repetition_count
                        FROM workouts AS w
                        LEFT JOIN workout_reps AS r ON r.workout_id = w.id
                        WHERE w.user_id IS NOT NULL
                        GROUP BY w.user_id
                    ) AS workout_summary ON workout_summary.user_id = u.id
                    ORDER BY u.created_at DESC`
                ).all();
                sendJson(res, 200, { users: users.map((user) => ({
                    ...user,
                    workoutCount: Number(user.workoutCount),
                    repetitionCount: Number(user.repetitionCount)
                })) });
                return;
            }

            const adminUserWorkoutsMatch = route.match(/^\/api\/admin\/users\/([^/]+)\/workouts$/);
            if (adminUserWorkoutsMatch) {
                if (method !== "GET") {
                    res.setHeader("Allow", "GET");
                    fail(405, "METHOD_NOT_ALLOWED", "Use GET to read a user's workouts.");
                }
                await requireTeacher(req, db);
                let targetId;
                try {
                    targetId = decodeURIComponent(adminUserWorkoutsMatch[1]);
                } catch {
                    fail(400, "INVALID_ID", "User ID is invalid.");
                }
                if (!targetId || targetId.length > 100) fail(400, "INVALID_ID", "User ID is invalid.");
                const user = await db.prepare("SELECT id FROM users WHERE id = ?").get(targetId);
                if (!user) fail(404, "NOT_FOUND", "User account not found.");
                const rows = await db.prepare(
                    "SELECT * FROM workouts WHERE user_id = ? ORDER BY date DESC"
                ).all(targetId);
                sendJson(res, 200, { workouts: await mapWorkoutRows(db, rows) });
                return;
            }

            const adminUserMatch = route.match(/^\/api\/admin\/users\/([^/]+)$/);
            if (adminUserMatch) {
                let targetId;
                try {
                    targetId = decodeURIComponent(adminUserMatch[1]);
                } catch {
                    fail(400, "INVALID_ID", "User ID is invalid.");
                }
                if (!targetId || targetId.length > 100) fail(400, "INVALID_ID", "User ID is invalid.");

                const admin = await requireTeacher(req, db);
                if (method === "PATCH") {
                    const changes = validateAdminProfileChanges(await readJson(req));
                    const assignments = [];
                    const params = [];
                    if (Object.hasOwn(changes, "name")) {
                        assignments.push("name = ?");
                        params.push(changes.name);
                    }
                    if (Object.hasOwn(changes, "email")) {
                        assignments.push("email = ?");
                        params.push(changes.email);
                    }
                    params.push(targetId);
                    try {
                        const result = await db.prepare(
                            `UPDATE users SET ${assignments.join(", ")} WHERE id = ?`
                        ).run(...params);
                        if (!result.changes) fail(404, "NOT_FOUND", "User account not found.");
                    } catch (error) {
                        if (isUniqueViolation(error)) {
                            fail(409, "EMAIL_EXISTS", "That email address is already in use.");
                        }
                        throw error;
                    }
                    sendJson(res, 200, { user: await publicUser(db, targetId) });
                    return;
                }

                if (method === "DELETE") {
                    if (targetId === admin.id) {
                        fail(409, "CANNOT_DELETE_SELF", "Use the Account page to manage your own account.");
                    }
                    const result = await db.prepare("DELETE FROM users WHERE id = ?").run(targetId);
                    if (!result.changes) fail(404, "NOT_FOUND", "User account not found.");
                    sendNoContent(res);
                    return;
                }

                res.setHeader("Allow", "PATCH, DELETE");
                fail(405, "METHOD_NOT_ALLOWED", "Use PATCH or DELETE for an admin user action.");
            }

            if (route === "/api/auth/signup" && method === "POST") {
                const body = validateSignup(await readJson(req));
                const { hash, salt } = hashPassword(body.password);
                const id = crypto.randomUUID();
                const createdAt = new Date().toISOString();
                try {
                    await db.prepare(
                        "INSERT INTO users (id, name, email, password_hash, password_salt, provider, created_at) VALUES (?, ?, ?, ?, ?, 'password', ?)"
                    ).run(id, body.name, body.email, hash, salt, createdAt);
                } catch (error) {
                    if (isUniqueViolation(error)) {
                        fail(409, "EMAIL_EXISTS", "An account with this email already exists.");
                    }
                    throw error;
                }
                await activateUserSession(req, res, db, id, 7 * 24 * 60 * 60);
                sendJson(res, 201, { user: await publicUser(db, id) });
                return;
            }

            if (route === "/api/auth/login" && method === "POST") {
                const body = await readJson(req);
                const email = normalizeEmail(body.email);
                if (typeof body.password !== "string" || body.password.length > 128) {
                    fail(400, "VALIDATION_ERROR", "Enter your password.");
                }
                const user = await db.prepare("SELECT * FROM users WHERE email = ?").get(email);
                const matches = user?.password_hash && user?.password_salt
                    ? passwordMatches(body.password, user.password_salt, user.password_hash)
                    : passwordMatches(body.password, "00112233445566778899aabbccddeeff",
                        hashPassword("invalid-password", Buffer.from("00112233445566778899aabbccddeeff", "hex")).hash);
                if (!user || !matches) {
                    fail(401, "INVALID_CREDENTIALS", "Incorrect email or password.");
                }
                const remember = body.remember === true;
                await activateUserSession(
                    req,
                    res,
                    db,
                    user.id,
                    remember ? 7 * 24 * 60 * 60 : 30 * 24 * 60 * 60,
                    remember ? 7 * 24 * 60 * 60 : null
                );
                sendJson(res, 200, { user: await publicUser(db, user.id) });
                return;
            }

            if (route === "/api/auth/google" && method === "POST") {
                const body = await readJson(req);
                const claims = await googleVerifier(body.credential);
                const email = normalizeEmail(claims.email);
                const name = typeof claims.name === "string" && claims.name.trim()
                    ? claims.name.trim().slice(0, 60)
                    : email.split("@")[0].slice(0, 60);
                const picture = typeof claims.picture === "string" &&
                    claims.picture.length <= 2048 && claims.picture.startsWith("https://")
                    ? claims.picture : "";
                let user = await db.prepare("SELECT id FROM users WHERE email = ?").get(email);
                const isNew = !user;
                if (isNew) {
                    const id = crypto.randomUUID();
                    await db.prepare(
                        "INSERT INTO users (id, name, email, provider, picture, created_at) VALUES (?, ?, ?, 'google', ?, ?)"
                    ).run(id, name, email, picture, new Date().toISOString());
                    user = { id };
                } else {
                    await db.prepare("UPDATE users SET picture = ? WHERE id = ?").run(picture, user.id);
                }
                await activateUserSession(req, res, db, user.id, 7 * 24 * 60 * 60);
                sendJson(res, 200, { user: await publicUser(db, user.id), isNew });
                return;
            }

            if (route === "/api/auth/logout" && method === "POST") {
                const session = await findSession(req, db);
                if (session) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(session.token_hash);
                clearCookie(res, req);
                sendNoContent(res);
                return;
            }

            if (route === "/api/auth/profile" && method === "PATCH") {
                const user = await requireUser(req, db);
                const body = await readJson(req);
                const keys = Object.keys(body);
                const allowed = new Set(["name", "email", "newPassword"]);
                if (keys.some((key) => !allowed.has(key)) || !keys.length) {
                    fail(400, "VALIDATION_ERROR", "Provide name, email, or a new password.");
                }
                const name = body.name === undefined ? user.name : requireString(body.name, "Name", 2, 60);
                const email = body.email === undefined ? user.email : normalizeEmail(body.email);
                let passwordHash;
                let passwordSalt;
                if (body.newPassword !== undefined && body.newPassword !== "") {
                    if (typeof body.newPassword !== "string" || body.newPassword.length < 8 ||
                        body.newPassword.length > 128) {
                        fail(400, "VALIDATION_ERROR", "Password must be between 8 and 128 characters.");
                    }
                    ({ hash: passwordHash, salt: passwordSalt } = hashPassword(body.newPassword));
                }
                try {
                    if (passwordHash) {
                        await db.prepare(
                            "UPDATE users SET name = ?, email = ?, password_hash = ?, password_salt = ? WHERE id = ?"
                        ).run(name, email, passwordHash, passwordSalt, user.id);
                    } else {
                        await db.prepare("UPDATE users SET name = ?, email = ? WHERE id = ?")
                            .run(name, email, user.id);
                    }
                } catch (error) {
                    if (isUniqueViolation(error)) {
                        fail(409, "EMAIL_EXISTS", "That email is already in use.");
                    }
                    throw error;
                }
                sendJson(res, 200, { user: await publicUser(db, user.id) });
                return;
            }

            if (route === "/api/auth/account" && method === "DELETE") {
                const user = await requireUser(req, db);
                await db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
                clearCookie(res, req);
                sendNoContent(res);
                return;
            }

            if (route === "/api/planner/profile" && method === "GET") {
                const user = await requireUser(req, db);
                const row = await db.prepare(FITNESS_PROFILE_SQL).get(user.id);
                sendJson(res, 200, { profile: mapFitnessProfile(row) });
                return;
            }

            if (route === "/api/planner/profile" && method === "PATCH") {
                const user = await requireUser(req, db);
                const body = await readJson(req);
                const profile = await db.transaction(async (tx) => {
                    const existing = await tx.prepare(FITNESS_PROFILE_SQL).get(user.id);
                    const values = validateFitnessProfile(body, existing);
                    const now = new Date().toISOString();
                    await tx.prepare(`INSERT INTO user_fitness_profiles (
                        user_id, fitness_goal, experience_level, equipment, equipment_custom, workout_days,
                        duration_minutes, preferred_exercise_ids, avoided_exercise_ids, setting, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (user_id) DO UPDATE SET
                        fitness_goal = excluded.fitness_goal,
                        experience_level = excluded.experience_level,
                        equipment = excluded.equipment,
                        equipment_custom = excluded.equipment_custom,
                        workout_days = excluded.workout_days,
                        duration_minutes = excluded.duration_minutes,
                        preferred_exercise_ids = excluded.preferred_exercise_ids,
                        avoided_exercise_ids = excluded.avoided_exercise_ids,
                        setting = excluded.setting,
                        updated_at = excluded.updated_at`).run(
                        user.id,
                        values.fitnessGoal,
                        values.experienceLevel,
                        JSON.stringify(values.equipment),
                        values.equipmentCustom,
                        values.workoutDays,
                        values.durationMinutes,
                        JSON.stringify(values.preferredExerciseIds),
                        JSON.stringify(values.avoidedExerciseIds),
                        values.setting,
                        now,
                        now
                    );
                    return mapFitnessProfile(await tx.prepare(FITNESS_PROFILE_SQL).get(user.id));
                });
                sendJson(res, 200, { profile });
                return;
            }

            if (route === "/api/diet/generate" && method === "POST") {
                const user = await requireUser(req, db);
                if (url.searchParams.size) fail(400, "VALIDATION_ERROR", "Diet generation does not accept query parameters.");
                const body = await readJson(req);
                const preferences = validateDietaryPreferences(body);
                if (preferences.error) {
                    const missing = !body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "dietaryPreference") || !Object.hasOwn(body, "allergies");
                    fail(400, missing ? "DIETARY_PREFERENCES_REQUIRED" : "VALIDATION_ERROR", preferences.error);
                }
                if (generatingDietPlans.has(user.id)) {
                    fail(409, "GENERATION_IN_PROGRESS", "A diet preview is already being generated for this account.");
                }
                generatingDietPlans.add(user.id);
                try {
                    const profileRow = await db.prepare(FITNESS_PROFILE_SQL).get(user.id);
                    if (!profileRow) fail(409, "PROFILE_REQUIRED", "Save your fitness profile before generating a diet preview.");
                    const profile = mapFitnessProfile(profileRow);
                    await enforceGenerationRateLimit(db, user.id, typeof options.generationNow === "function" ? options.generationNow() : Date.now());
                    let provider = null;
                    let generated = null;
                    let generationSource = "ai";
                    try {
                        provider = options.dietPlanProvider || createOpenAiProvider();
                        generated = await provider.generateStructuredOutput({
                            schemaName: "formfit_indian_daily_diet_plan",
                            schema: dietPlanSchema(),
                            instructions: dietPlanInstructions(),
                            input: buildDietPlanInput(profile, preferences.value)
                        });
                    } catch {
                        generated = null;
                        generationSource = "rules";
                    }

                    let validated = generationSource === "ai" ? validateDietPlan(generated, preferences.value) : null;
                    if (!validated && generationSource === "ai") generationSource = "rules";
                    if (generationSource === "rules") {
                        try {
                            generated = generateRuleBasedDietPlan(profile, preferences.value);
                            validated = validateDietPlan({ meals: generated.meals }, preferences.value);
                        } catch {
                            validated = null;
                        }
                        if (!validated) fail(422, "NO_SAFE_DIET_PLAN", "FormFit could not create a meal plan that matches the supplied dietary preference and allergies. Review those details and try again.");
                    }
                    sendJson(res, 200, {
                        preview: {
                            ...validated,
                            fitnessGoal: profile.fitnessGoal,
                            dietaryPreference: preferences.value.dietaryPreference,
                            allergies: preferences.value.allergies,
                            note: "General food-planning information only. Nutrition values are estimates, not medical advice or individualized targets."
                        },
                        generation: {
                            source: generationSource,
                            provider: generationSource === "ai" ? (provider.provider || "openai") : null,
                            model: generationSource === "ai" ? (provider.model || null) : null,
                            ...(generationSource === "rules" ? { notice: "AI generation was unavailable or its draft failed validation. This preview was created with FormFit rules." } : {})
                        }
                    });
                } finally {
                    generatingDietPlans.delete(user.id);
                }
                return;
            }

            if (route === "/api/diet/plans" && (method === "GET" || method === "POST")) {
                const user = await requireUser(req, db);
                if (url.searchParams.size) fail(400, "VALIDATION_ERROR", "Diet plan history does not accept query parameters.");
                if (method === "GET") {
                    const rows = await db.prepare(`SELECT id, plan_json, created_at FROM diet_plans
                        WHERE user_id = ? ORDER BY created_at DESC`).all(user.id);
                    const plans = rows.map((row) => ({
                        id: row.id,
                        ...JSON.parse(row.plan_json),
                        createdAt: row.created_at
                    }));
                    sendJson(res, 200, { plans });
                    return;
                }

                const body = await readJson(req);
                if (!body || typeof body !== "object" || Array.isArray(body) ||
                    Object.keys(body).some((key) => !["approved", "preview"].includes(key)) ||
                    body.approved !== true || !body.preview || typeof body.preview !== "object" || Array.isArray(body.preview)) {
                    fail(400, "VALIDATION_ERROR", "Explicitly approve a complete diet preview before saving it.");
                }
                const preview = body.preview;
                if (Object.keys(preview).some((key) => !["period", "fitnessGoal", "dietaryPreference", "allergies", "meals", "nutrition", "note"].includes(key)) ||
                    preview.period !== "one-day" || !Array.isArray(preview.meals) || !preview.nutrition || typeof preview.nutrition !== "object") {
                    fail(400, "VALIDATION_ERROR", "The submitted diet preview has unsupported or missing fields.");
                }

                try {
                    const savedPlan = await db.transaction(async (tx) => {
                        const profileRow = await tx.prepare(FITNESS_PROFILE_SQL).get(user.id);
                        if (!profileRow) fail(409, "PROFILE_REQUIRED", "Save your fitness profile before saving a diet plan.");
                        const profile = mapFitnessProfile(profileRow);
                        if (preview.fitnessGoal !== profile.fitnessGoal) {
                            fail(400, "VALIDATION_ERROR", "The diet preview no longer matches your saved fitness goal. Generate it again.");
                        }
                        const preferences = validateDietaryPreferences({
                            dietaryPreference: preview.dietaryPreference,
                            allergies: preview.allergies
                        });
                        if (preferences.error) fail(400, "VALIDATION_ERROR", preferences.error);
                        const validated = validateDietPlan({ meals: preview.meals }, preferences.value);
                        if (!validated) fail(400, "VALIDATION_ERROR", "The diet preview failed the current dietary, serving, or nutrition checks.");
                        const nutrition = preview.nutrition;
                        const nutritionMatches = nutrition.calories === validated.nutrition.calories &&
                            nutrition.proteinG === validated.nutrition.proteinG &&
                            nutrition.carbohydratesG === validated.nutrition.carbohydratesG &&
                            nutrition.fatG === validated.nutrition.fatG &&
                            nutrition.isEstimate === true && nutrition.label === validated.nutrition.label &&
                            Object.keys(nutrition).every((key) => ["calories", "proteinG", "carbohydratesG", "fatG", "isEstimate", "label"].includes(key));
                        if (!nutritionMatches) fail(400, "VALIDATION_ERROR", "The nutrition estimates do not match the validated meal servings.");

                        // Persist only meal content and recalculated estimates; request-only
                        // dietary preferences, allergy selections, and profile context are omitted.
                        const persistedPlan = {
                            period: validated.period,
                            meals: validated.meals,
                            nutrition: validated.nutrition
                        };
                        const planJson = JSON.stringify(persistedPlan);
                        const contentHash = crypto.createHash("sha256").update(planJson).digest("hex");
                        const id = crypto.randomUUID();
                        const createdAt = new Date().toISOString();
                        await tx.prepare(`INSERT INTO diet_plans (id, user_id, content_hash, plan_json, created_at)
                            VALUES (?, ?, ?, ?, ?)`).run(id, user.id, contentHash, planJson, createdAt);
                        return { id, ...persistedPlan, createdAt };
                    });
                    sendJson(res, 201, { plan: savedPlan });
                } catch (error) {
                    if (isUniqueViolation(error)) fail(409, "DIET_PLAN_DUPLICATE", "This exact diet plan has already been saved to your history.");
                    throw error;
                }
                return;
            }

            if (route === "/api/plans/generate" && method === "POST") {
                const user = await requireUser(req, db);
                if (url.searchParams.size) fail(400, "VALIDATION_ERROR", "Plan generation does not accept query parameters.");
                const body = await readJson(req);
                if (!body || typeof body !== "object" || Array.isArray(body) ||
                    Object.keys(body).some((key) => key !== "startDate")) {
                    fail(400, "VALIDATION_ERROR", "Only an optional startDate may be provided; the saved profile is used for generation.");
                }
                const startDate = Object.hasOwn(body, "startDate")
                    ? validatePlanStartDate(body.startDate)
                    : currentWeekStartDate();
                if (generatingExercisePlans.has(user.id)) {
                    fail(409, "GENERATION_IN_PROGRESS", "A plan is already being generated for this account.");
                }
                generatingExercisePlans.add(user.id);
                try {
                    const profileRow = await db.prepare(FITNESS_PROFILE_SQL).get(user.id);
                    if (!profileRow) fail(409, "PROFILE_REQUIRED", "Save your fitness profile before generating a plan.");
                    const profile = mapFitnessProfile(profileRow);
                    try {
                        assertSupportedRuleProfile(profile);
                    } catch (error) {
                        fail(422, "PROFILE_UNSUPPORTED", error.message || "Update your saved fitness profile before generating a plan.");
                    }
                    const candidates = getCompatibleExercises(profile, LIBRARY_EXERCISES);
                    if (!candidates.length) {
                        fail(422, "NO_COMPATIBLE_EXERCISES", "Your profile has no catalog exercises matching its equipment and experience. Update your profile and try again.");
                    }

                    await enforceGenerationRateLimit(db, user.id, typeof options.generationNow === "function" ? options.generationNow() : Date.now());
                    let provider = null;
                    let generated = null;
                    let generationSource = "ai";
                    try {
                        provider = options.exercisePlanProvider || createOpenAiProvider();
                        generated = await provider.generateStructuredOutput({
                            schemaName: "formfit_weekly_exercise_plan",
                            schema: exercisePlanSchema(candidates),
                            instructions: exercisePlanInstructions(),
                            input: buildExercisePlanInput(profile, candidates, startDate)
                        });
                    } catch (error) {
                        // Provider messages can contain vendor details. The rule-based fallback
                        // is deterministic and does not require credentials or network access.
                        generated = null;
                        generationSource = "rules";
                    }

                    let values;
                    const validateDraft = (draft) => {
                        if (!draft || typeof draft !== "object" || Array.isArray(draft) ||
                            Object.keys(draft).some((key) => !["name", "notes", "days"].includes(key))) return null;
                        try {
                            const validated = validatePlanValues({
                                name: draft.name,
                                fitnessGoal: profile.fitnessGoal,
                                experienceLevel: profile.experienceLevel,
                                status: "draft",
                                notes: draft.notes,
                                startDate,
                                days: draft.days
                            });
                            return validateGeneratedPlanRules(validated, profile, LIBRARY_EXERCISES).length ? null : validated;
                        } catch {
                            return null;
                        }
                    };
                    values = generationSource === "ai" ? validateDraft(generated) : null;
                    if (!values && generationSource === "ai") {
                        generationSource = "rules";
                    }

                    if (generationSource === "rules") {
                        try {
                            generated = generateRuleBasedExercisePlan(profile, startDate, LIBRARY_EXERCISES);
                            values = validateDraft(generated);
                        } catch {
                            values = null;
                        }
                        if (!values) {
                            fail(422, "NO_SAFE_RULE_PLAN", "FormFit could not create a safe plan from the exercises available for this profile. Update your equipment, experience, or workout frequency and try again.");
                        }
                    }

                    sendJson(res, 200, {
                        preview: {
                            name: values.name,
                            fitnessGoal: values.fitnessGoal,
                            experienceLevel: values.experienceLevel,
                            status: "draft",
                            notes: values.notes,
                            startDate: values.startDate,
                            days: values.days
                        },
                        generation: {
                            source: generationSource,
                            provider: generationSource === "ai" ? (provider.provider || "openai") : null,
                            model: generationSource === "ai" ? (provider.model || null) : null,
                            ...(generationSource === "rules" ? { notice: "AI generation was unavailable or its draft did not pass validation. This preview was generated with FormFit rules." } : {})
                        }
                    });
                } finally {
                    generatingExercisePlans.delete(user.id);
                }
                return;
            }

            if (route === "/api/plans" && method === "GET") {
                const user = await requireUser(req, db);
                const statusValues = url.searchParams.getAll("status");
                if (url.searchParams.size > (statusValues.length ? 1 : 0) || statusValues.length > 1) {
                    fail(400, "VALIDATION_ERROR", "Only one status filter is supported.");
                }
                const status = statusValues[0];
                if (status !== undefined && !PLAN_STATUSES.has(status)) {
                    fail(400, "VALIDATION_ERROR", "Plan status must be draft, active, or archived.");
                }
                const rows = status === undefined
                    ? await db.prepare(`SELECT * FROM exercise_plans WHERE user_id = ?
                        ORDER BY start_date DESC, created_at DESC`).all(user.id)
                    : await db.prepare(`SELECT * FROM exercise_plans WHERE user_id = ? AND status = ?
                        ORDER BY start_date DESC, created_at DESC`).all(user.id, status);
                sendJson(res, 200, { plans: rows.map(mapPlanRow) });
                return;
            }

            if (route === "/api/plans" && method === "POST") {
                const user = await requireUser(req, db);
                const body = await readJson(req);
                const values = validatePlanValues(body);
                const id = crypto.randomUUID();
                const now = new Date().toISOString();
                try {
                    const plan = await db.transaction(async (tx) => {
                        await tx.prepare(`INSERT INTO exercise_plans
                            (id, user_id, name, fitness_goal, experience_level, creation_method, start_date, end_date,
                             status, notes, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?)`).run(
                            id, user.id, values.name, values.fitnessGoal, values.experienceLevel,
                            values.startDate, values.endDate, values.status, values.notes, now, now
                        );
                        await insertPlanDays(tx, user.id, id, values.days);
                        return readPlan(tx, user.id, id);
                    });
                    sendJson(res, 201, { plan });
                } catch (error) {
                    if (isUniqueViolation(error)) fail(409, "ACTIVE_PLAN_EXISTS", "This account already has an active plan.");
                    throw error;
                }
                return;
            }

            const completionMatch = route.match(/^\/api\/plans\/([^/]+)\/exercises\/([^/]+)\/completion$/);
            if (completionMatch) {
                const user = await requireUser(req, db);
                let planId;
                let plannedExerciseId;
                try {
                    planId = decodeURIComponent(completionMatch[1]);
                    plannedExerciseId = decodeURIComponent(completionMatch[2]);
                } catch {
                    fail(400, "INVALID_ID", "Plan or planned exercise ID is invalid.");
                }
                planId = requireString(planId, "Plan ID", 1, 80);
                plannedExerciseId = requireString(plannedExerciseId, "Planned exercise ID", 1, 80);

                if (method === "POST") {
                    const values = validateCompletionBody(await readJson(req));
                    try {
                        const completion = await db.transaction(async (tx) => {
                            const planned = await ownedPlannedExercise(tx, user.id, planId, plannedExerciseId);
                            if (!planned) fail(404, "NOT_FOUND", "Planned exercise not found.");

                            if (values.workoutId) {
                                const workout = await tx.prepare(`SELECT id FROM workouts
                                    WHERE id = ? AND user_id = ? AND exercise = ?`)
                                    .get(values.workoutId, user.id, planned.exercise_id);
                                if (!workout) {
                                    fail(400, "VALIDATION_ERROR", "Linked workout must belong to your account and match this planned exercise.");
                                }
                            }

                            const completionId = crypto.randomUUID();
                            const completedAt = new Date().toISOString();
                            await tx.prepare(`INSERT INTO exercise_completions
                                (id, user_id, plan_id, planned_exercise_id, exercise_id, workout_id, source, completed_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
                                completionId, user.id, planId, plannedExerciseId, planned.exercise_id,
                                values.workoutId, values.source, completedAt
                            );
                            const row = await tx.prepare(`SELECT id, user_id, plan_id, planned_exercise_id,
                                    exercise_id, workout_id, source, completed_at
                                FROM exercise_completions
                                WHERE id = ? AND user_id = ? AND plan_id = ? AND planned_exercise_id = ?`)
                                .get(completionId, user.id, planId, plannedExerciseId);
                            return mapCompletion(row);
                        });
                        sendJson(res, 201, { completion });
                    } catch (error) {
                        if (isUniqueViolation(error)) {
                            fail(409, "COMPLETION_EXISTS", "This planned exercise is already marked complete.");
                        }
                        throw error;
                    }
                    return;
                }

                if (method === "DELETE") {
                    await db.transaction(async (tx) => {
                        const planned = await ownedPlannedExercise(tx, user.id, planId, plannedExerciseId);
                        if (!planned) fail(404, "NOT_FOUND", "Planned exercise not found.");
                        const completion = await tx.prepare(`SELECT id FROM exercise_completions
                            WHERE user_id = ? AND plan_id = ? AND planned_exercise_id = ?`)
                            .get(user.id, planId, plannedExerciseId);
                        if (!completion) fail(404, "COMPLETION_NOT_FOUND", "This planned exercise has no completion to undo.");
                        const result = await tx.prepare(`DELETE FROM exercise_completions
                            WHERE id = ? AND user_id = ? AND plan_id = ? AND planned_exercise_id = ?`)
                            .run(completion.id, user.id, planId, plannedExerciseId);
                        if (!result.changes) {
                            fail(404, "COMPLETION_NOT_FOUND", "This planned exercise has no completion to undo.");
                        }
                    });
                    sendJson(res, 200, { deleted: true });
                    return;
                }

                res.setHeader("Allow", "POST, DELETE");
                fail(405, "METHOD_NOT_ALLOWED", "Use POST or DELETE for an exercise completion.");
            }

            const planMatch = route.match(/^\/api\/plans\/([^/]+)$/);
            if (planMatch) {
                const user = await requireUser(req, db);
                let planId;
                try {
                    planId = decodeURIComponent(planMatch[1]);
                } catch {
                    fail(400, "INVALID_ID", "Plan ID is invalid.");
                }
                planId = requireString(planId, "Plan ID", 1, 80);
                if (method === "GET") {
                    const plan = await readPlan(db, user.id, planId, { includeCompletions: true });
                    if (!plan) fail(404, "NOT_FOUND", "Plan not found.");
                    sendJson(res, 200, { plan });
                    return;
                }
                if (method === "PATCH") {
                    const body = await readJson(req);
                    try {
                        const plan = await db.transaction(async (tx) => {
                            const existing = await readPlan(tx, user.id, planId);
                            if (!existing) fail(404, "NOT_FOUND", "Plan not found.");
                            const values = validatePlanValues(body, existing, daysForPlanValidation(existing));
                            let replaceDays = false;
                            if (Object.hasOwn(body, "days")) {
                                const currentDays = daysForPlanValidation(existing);
                                replaceDays = JSON.stringify(values.days) !== JSON.stringify(currentDays);
                                if (replaceDays) {
                                    const completion = await tx.prepare(`SELECT 1 FROM exercise_completions
                                        WHERE user_id = ? AND plan_id = ? LIMIT 1`).get(user.id, planId);
                                    if (completion) {
                                        fail(409, "PLAN_HAS_COMPLETIONS", "Undo this week's exercise completions before changing its planned exercises.");
                                    }
                                }
                            }
                            const now = new Date().toISOString();
                            await tx.prepare(`UPDATE exercise_plans SET name = ?, fitness_goal = ?, experience_level = ?,
                                start_date = ?, end_date = ?, status = ?, notes = ?, updated_at = ?
                                WHERE id = ? AND user_id = ?`).run(
                                values.name, values.fitnessGoal, values.experienceLevel, values.startDate,
                                values.endDate, values.status, values.notes, now, planId, user.id
                            );
                            if (replaceDays) {
                                await tx.prepare("DELETE FROM planned_workout_days WHERE plan_id = ? AND user_id = ?")
                                    .run(planId, user.id);
                                await insertPlanDays(tx, user.id, planId, values.days);
                            }
                            return readPlan(tx, user.id, planId);
                        });
                        sendJson(res, 200, { plan });
                    } catch (error) {
                        if (isUniqueViolation(error)) fail(409, "ACTIVE_PLAN_EXISTS", "This account already has an active plan.");
                        throw error;
                    }
                    return;
                }
                res.setHeader("Allow", "GET, PATCH");
                fail(405, "METHOD_NOT_ALLOWED", "Use GET or PATCH for a plan.");
            }

            if (route === "/api/workouts" && method === "GET") {
                const owner = await ownerForWorkouts(req, res, db);
                sendJson(res, 200, { workouts: await getWorkoutList(db, owner) });
                return;
            }

            if (route === "/api/workouts/import" && method === "POST") {
                const owner = await ownerForWorkouts(req, res, db);
                const body = await readJson(req);
                if (!Array.isArray(body.workouts) || body.workouts.length > 500) {
                    fail(400, "VALIDATION_ERROR", "Import must contain a list of at most 500 workouts.");
                }
                const importedCount = await db.transaction(async (tx) => {
                    const imported = [];
                    for (const legacy of body.workouts) {
                        if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) {
                            fail(400, "VALIDATION_ERROR", "Each imported workout must be an object.");
                        }
                        const legacyId = requireString(legacy.id, "Legacy workout ID", 1, 100);
                        const parsedDate = new Date(legacy.date);
                        if (!Number.isFinite(parsedDate.getTime())) {
                            fail(400, "VALIDATION_ERROR", "Imported workout date is invalid.");
                        }
                        const data = validateWorkout({
                            exercise: legacy.exercise,
                            formScore: legacy.formScore ?? null,
                            repCount: legacy.repCount,
                            rangeOfMotion: legacy.rangeOfMotion ?? null,
                            tempo: legacy.tempo ?? null,
                            durationSeconds: legacy.durationSeconds ?? null,
                            bestHoldSeconds: legacy.bestHoldSeconds ?? null,
                            reps: legacy.reps || [],
                            title: legacy.title || "",
                            notes: legacy.notes || ""
                        });
                        const before = owner.userId
                            ? await tx.prepare("SELECT id FROM workouts WHERE user_id = ? AND legacy_id = ?")
                                .get(owner.userId, legacyId)
                            : await tx.prepare("SELECT id FROM workouts WHERE guest_id = ? AND legacy_id = ?")
                                .get(owner.guestId, legacyId);
                        const workout = await insertWorkout(tx, owner, data, {
                            legacyId,
                            date: parsedDate.toISOString()
                        });
                        if (!before) imported.push(workout);
                    }
                    return imported.length;
                });
                sendJson(res, 200, { imported: importedCount });
                return;
            }

            if (route === "/api/workouts" && method === "POST") {
                const owner = await ownerForWorkouts(req, res, db);
                const data = validateWorkout(await readJson(req));
                const idempotencyKey = req.headers["idempotency-key"];
                if (idempotencyKey !== undefined) {
                    if (!owner.userId) fail(400, "IDEMPOTENCY_REQUIRES_ACCOUNT", "Workout idempotency keys require a signed-in account.");
                    if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
                        fail(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key must be 8–200 letters, numbers, dots, underscores, colons, or hyphens.");
                    }
                    const payloadHash = crypto.createHash("sha256").update(JSON.stringify(data)).digest("hex");
                    const existingForKey = async (queryDb) => queryDb.prepare(
                        "SELECT payload_hash, workout_id FROM workout_idempotency_keys WHERE user_id = ? AND idempotency_key = ?"
                    ).get(owner.userId, idempotencyKey);
                    const replay = async (entry) => {
                        if (entry.payload_hash !== payloadHash) fail(409, "IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used with a different workout payload.");
                        const workout = await ownedWorkout(db, owner, entry.workout_id);
                        if (!workout) fail(500, "IDEMPOTENCY_RESULT_MISSING", "The saved workout for this idempotency key is unavailable.");
                        sendJson(res, 200, { workout });
                    };
                    try {
                        const result = await db.transaction(async (tx) => {
                            const existing = await existingForKey(tx);
                            if (existing) return { replay: existing };
                            const workout = await insertWorkout(tx, owner, data);
                            await tx.prepare("INSERT INTO workout_idempotency_keys (user_id, idempotency_key, payload_hash, workout_id, created_at) VALUES (?, ?, ?, ?, ?)")
                                .run(owner.userId, idempotencyKey, payloadHash, workout.id, new Date().toISOString());
                            return { workout };
                        });
                        if (result.replay) await replay(result.replay);
                        else sendJson(res, 201, { workout: result.workout });
                    } catch (error) {
                        if (!isUniqueViolation(error)) throw error;
                        const existing = await existingForKey(db);
                        if (!existing) throw error;
                        await replay(existing);
                    }
                    return;
                }
                const workout = await db.transaction((tx) => insertWorkout(tx, owner, data));
                sendJson(res, 201, { workout });
                return;
            }

            if (route === "/api/workouts" && method === "DELETE") {
                const owner = await ownerForWorkouts(req, res, db);
                const result = owner.userId
                    ? await db.prepare("DELETE FROM workouts WHERE user_id = ?").run(owner.userId)
                    : await db.prepare("DELETE FROM workouts WHERE guest_id = ?").run(owner.guestId);
                sendJson(res, 200, { deleted: result.changes });
                return;
            }

            const workoutMatch = route.match(/^\/api\/workouts\/([^/]+)$/);
            if (workoutMatch) {
                let id;
                try {
                    id = decodeURIComponent(workoutMatch[1]);
                } catch {
                    fail(400, "INVALID_ID", "Workout ID is invalid.");
                }
                if (!id || id.length > 100) fail(400, "INVALID_ID", "Workout ID is invalid.");
                const owner = await ownerForWorkouts(req, res, db);
                if (method === "GET") {
                    const workout = await ownedWorkout(db, owner, id);
                    if (!workout) fail(404, "NOT_FOUND", "Workout not found.");
                    sendJson(res, 200, { workout });
                    return;
                }
                if (method === "PATCH") {
                    const changes = validateWorkoutChanges(await readJson(req));
                    const workout = await updateOwnedWorkout(db, owner, id, changes);
                    if (!workout) fail(404, "NOT_FOUND", "Workout not found.");
                    sendJson(res, 200, { workout });
                    return;
                }
                if (method === "DELETE") {
                    if (!await removeOwnedWorkout(db, owner, id)) fail(404, "NOT_FOUND", "Workout not found.");
                    sendNoContent(res);
                    return;
                }
                res.setHeader("Allow", "GET, PATCH, DELETE");
                fail(405, "METHOD_NOT_ALLOWED", "Use GET, PATCH, or DELETE for a workout.");
            }

            fail(404, "NOT_FOUND", "API endpoint not found.");
        } catch (error) {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            const status = error instanceof HttpError ? error.status : 500;
            const code = error instanceof HttpError ? error.code : "INTERNAL_ERROR";
            const message = error instanceof HttpError ? error.message : "Something went wrong.";
            if (status >= 500) console.error(error);
            sendJson(res, status, { error: { code, message, ...error.details } }, error.headers);
        }
    }

    return { db: database, store: db, handler };
}

function startServer(options = {}) {
    const app = createApp(options);
    const server = http.createServer(app.handler);
    const port = Number(options.port ?? process.env.PORT ?? 5501);
    const host = options.host || process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
    Promise.resolve(app.store.ready).then(() => server.listen(port, host)).catch((error) => {
        server.emit("error", error);
    });
    return { ...app, server };
}

if (require.main === module) {
    const { server } = startServer();
    server.on("error", (error) => {
        if (error.code === "EADDRINUSE") {
            const port = Number(process.env.PORT || 5501);
            const configuredHost = process.env.HOST || "127.0.0.1";
            const displayHost = configuredHost.includes(":") && !configuredHost.startsWith("[")
                ? `[${configuredHost}]`
                : configuredHost;
            console.error(`Port ${port} is already in use. If FormFit is already running, open http://${displayHost}:${port}/signup.html. Otherwise stop the original server in its terminal with Ctrl+C, then run npm.cmd start once.`);
        } else {
            console.error(error);
        }
        process.exitCode = 1;
    });
    server.on("listening", () => {
        const address = server.address();
        const host = address.address === "::1"
            ? "localhost"
            : address.family === "IPv6" ? `[${address.address}]` : address.address;
        console.log("FormFit is running at http://" + host + ":" + address.port);
    });
}

module.exports = { createApp, startServer };
