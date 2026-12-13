import { getExerciseLibrary } from "./exercise-library.js";

export const PLANNER_GOALS = [
    ["muscle-gain", "Build muscle"], ["fat-loss", "Fat loss"],
    ["general-fitness", "General fitness"], ["strength", "Strength"],
    ["endurance", "Endurance"], ["flexibility", "Flexibility"]
];
export const PLANNER_EXPERIENCE = [
    ["beginner", "Beginner"], ["intermediate", "Intermediate"], ["advanced", "Advanced"]
];
export const PLANNER_EQUIPMENT = [
    ["bodyweight", "Bodyweight"], ["dumbbells", "Dumbbells"], ["barbell", "Barbell"],
    ["resistance-bands", "Resistance bands"], ["gym-machines", "Gym machines"], ["kettlebells", "Kettlebells"]
];
export const PLANNER_DURATIONS = [15, 30, 45, 60, 90];
export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const libraryIds = new Set(getExerciseLibrary().map(({ id }) => id));
const goalIds = new Set(PLANNER_GOALS.map(([id]) => id));
const experienceIds = new Set(PLANNER_EXPERIENCE.map(([id]) => id));
const equipmentIds = new Set(PLANNER_EQUIPMENT.map(([id]) => id));
const dietPreferenceIds = new Set(["vegetarian", "eggetarian", "non-vegetarian", "vegan"]);
const dietAllergyIds = new Set(["peanuts", "tree-nuts", "milk", "eggs", "fish", "shellfish", "soy", "wheat", "gluten", "sesame"]);

export function escapePlannerHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
}

export function buildDietRequest({ dietaryPreference, allergies = [], noKnownAllergies = false } = {}) {
    const errors = [];
    if (!dietPreferenceIds.has(dietaryPreference)) errors.push("Choose vegetarian, eggetarian, non-vegetarian, or vegan.");
    if (!Array.isArray(allergies) || allergies.some((allergy) => !dietAllergyIds.has(allergy)) ||
        new Set(allergies).size !== allergies.length) {
        errors.push("Choose allergies from the supported list.");
    }
    const hasAllergies = Array.isArray(allergies) && allergies.length > 0;
    if (noKnownAllergies === hasAllergies) errors.push("Select known allergies, or explicitly confirm that you have no known allergies.");
    return {
        errors,
        request: errors.length ? null : {
            dietaryPreference,
            allergies: noKnownAllergies ? [] : [...allergies]
        }
    };
}

export function validateProfileDraft(profile) {
    const errors = [];
    if (!goalIds.has(profile.fitnessGoal)) errors.push("Choose a supported fitness goal.");
    if (!experienceIds.has(profile.experienceLevel)) errors.push("Choose a supported experience level.");
    if (!Array.isArray(profile.equipment) || profile.equipment.some((item) => !equipmentIds.has(item))) {
        errors.push("Choose equipment from the supported list.");
    }
    if (!Number.isInteger(profile.workoutDays) || profile.workoutDays < 2 || profile.workoutDays > 6) {
        errors.push("Workout days must be between 2 and 6.");
    }
    if (!PLANNER_DURATIONS.includes(profile.durationMinutes)) errors.push("Choose a supported workout duration.");
    for (const key of ["preferredExerciseIds", "avoidedExerciseIds"]) {
        if (!Array.isArray(profile[key]) || profile[key].some((id) => !libraryIds.has(id))) {
            errors.push("Choose exercises from the exercise library.");
            break;
        }
    }
    if (Array.isArray(profile.preferredExerciseIds) && Array.isArray(profile.avoidedExerciseIds)
        && profile.preferredExerciseIds.some((id) => profile.avoidedExerciseIds.includes(id))) {
        errors.push("An exercise cannot be both preferred and avoided.");
    }
    if (typeof profile.equipmentCustom !== "string" || profile.equipmentCustom.length > 80) {
        errors.push("Custom equipment must be 80 characters or fewer.");
    }
    if (!["", "home", "gym"].includes(profile.setting)) errors.push("Choose home, gym, or leave setting blank.");
    return errors;
}

function optionalInteger(value, label, min, max, errors) {
    if (value === "" || value === null || value === undefined) return null;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        errors.push(`${label} must be a whole number from ${min} to ${max}.`);
        return null;
    }
    return parsed;
}

export function validatePlanDraft(plan) {
    const errors = [];
    if (typeof plan.name !== "string" || !plan.name.trim() || plan.name.trim().length > 80) {
        errors.push("Plan name is required and must be 80 characters or fewer.");
    }
    if (plan.fitnessGoal !== null && !goalIds.has(plan.fitnessGoal)) errors.push("Choose a supported fitness goal.");
    if (plan.experienceLevel !== null && !experienceIds.has(plan.experienceLevel)) errors.push("Choose a supported experience level.");
    if (!["draft", "active", "archived"].includes(plan.status)) errors.push("Choose draft, active, or archived status.");
    if (typeof plan.notes !== "string" || plan.notes.length > 400) errors.push("Plan notes must be 400 characters or fewer.");
    if (!Array.isArray(plan.days) || plan.days.length !== 7) return [...errors, "A weekly plan must include all seven days."];
    const days = new Set();
    const dayOrders = new Set();
    for (const day of plan.days) {
        if (!day || typeof day !== "object" || Array.isArray(day)) {
            errors.push("Each weekday must be a valid day entry.");
            continue;
        }
        if (!Number.isInteger(day.dayOfWeek) || day.dayOfWeek < 0 || day.dayOfWeek > 6 || days.has(day.dayOfWeek)) {
            errors.push("Each weekday must appear exactly once.");
            continue;
        }
        days.add(day.dayOfWeek);
        if (typeof day.isRestDay !== "boolean") errors.push(`${WEEKDAY_NAMES[day.dayOfWeek]} must be marked as workout or rest.`);
        if (!Number.isInteger(day.sortOrder) || day.sortOrder < 0 || day.sortOrder > 6 || dayOrders.has(day.sortOrder)) {
            errors.push("Weekday order must contain each position from 0 to 6 once.");
        } else dayOrders.add(day.sortOrder);
        if (typeof day.title !== "string" || day.title.length > 40) errors.push(`${WEEKDAY_NAMES[day.dayOfWeek]} title must be 40 characters or fewer.`);
        if (!Array.isArray(day.exercises)) {
            errors.push(`${WEEKDAY_NAMES[day.dayOfWeek]} needs an exercise list.`);
            continue;
        }
        if (day.isRestDay && day.exercises.length) errors.push(`${WEEKDAY_NAMES[day.dayOfWeek]} is a rest day and cannot have exercises.`);
        if (!day.isRestDay && !day.exercises.length) errors.push(`${WEEKDAY_NAMES[day.dayOfWeek]} needs at least one exercise.`);
        day.exercises.forEach((exercise) => {
            if (!exercise || typeof exercise !== "object" || Array.isArray(exercise)) {
                errors.push("Each planned exercise must be a valid exercise entry.");
                return;
            }
            if (!libraryIds.has(exercise.exerciseId)) errors.push("Choose an exercise from the exercise library.");
            if (!Number.isInteger(exercise.sortOrder) || exercise.sortOrder < 0 || exercise.sortOrder > 100) errors.push("Exercise order is invalid.");
            if (!Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 20) errors.push("Sets must be from 1 to 20.");
            if (exercise.reps !== null && (!Number.isInteger(exercise.reps) || exercise.reps < 1 || exercise.reps > 100)) errors.push("Reps must be from 1 to 100.");
            if (exercise.durationSeconds !== null && (!Number.isInteger(exercise.durationSeconds) || exercise.durationSeconds < 1 || exercise.durationSeconds > 7200)) errors.push("Duration must be from 1 to 7200 seconds.");
            if (exercise.reps === null && exercise.durationSeconds === null) errors.push("Each exercise needs reps, duration, or both.");
            if (!Number.isInteger(exercise.restSeconds) || exercise.restSeconds < 0 || exercise.restSeconds > 600) errors.push("Rest must be from 0 to 600 seconds.");
            if (typeof exercise.notes !== "string" || exercise.notes.length > 200) errors.push("Exercise instructions must be 200 characters or fewer.");
        });
    }
    if (days.size !== 7) errors.push("Each weekday must appear exactly once.");
    return [...new Set(errors)];
}

export function buildPlanPayload(fields, days) {
    const errors = [];
    if (!Array.isArray(days) || days.length !== 7) return { plan: null, errors: ["A weekly plan must include all seven days."] };
    if (days.some((day) => !day || typeof day !== "object" || Array.isArray(day))) {
        return { plan: null, errors: ["Each weekday must be a valid day entry."] };
    }
    const preparedDays = days.map((day) => ({
        dayOfWeek: day.dayOfWeek,
        isRestDay: day.isRestDay,
        title: String(day.title || "").trim(),
        sortOrder: day.dayOfWeek,
        exercises: day.isRestDay === true ? [] : (Array.isArray(day.exercises) ? day.exercises : []).map((exercise, sortOrder) => {
            if (!exercise || typeof exercise !== "object" || Array.isArray(exercise)) return exercise;
            return {
                exerciseId: exercise.exerciseId,
                sortOrder,
                sets: optionalInteger(exercise.sets, "Sets", 1, 20, errors),
                reps: optionalInteger(exercise.reps, "Reps", 1, 100, errors),
                durationSeconds: optionalInteger(exercise.durationSeconds, "Duration", 1, 7200, errors),
                restSeconds: optionalInteger(exercise.restSeconds, "Rest", 0, 600, errors) ?? 0,
                notes: String(exercise.notes || "").trim()
            };
        })
    }));
    const plan = {
        name: String(fields.name || "").trim(),
        fitnessGoal: fields.fitnessGoal || null,
        experienceLevel: fields.experienceLevel || null,
        status: fields.status,
        notes: String(fields.notes || "").trim(),
        days: preparedDays
    };
    return { plan, errors: [...errors, ...validatePlanDraft(plan)] };
}

export function plannerErrorMessage(error) {
    if (error?.status === 401 || error?.status === 403) return "Your session has expired. Sign in again to continue.";
    if (error?.status === 404 && error?.code === "COMPLETION_NOT_FOUND") return "This planned exercise has no completion to undo.";
    if (error?.status === 404) return "This plan could not be found. It may have been removed.";
    if (error?.status === 409) return error.message || "This change conflicts with an existing plan.";
    return error?.message || "Something went wrong. Please try again.";
}

export function planListState({ loading = false, error = null, plans = [] } = {}) {
    if (loading) return "loading";
    if (error) return "error";
    return plans.length ? "plans" : "empty";
}

export async function loadFitnessProfile(readProfile) {
    return readProfile();
}

export async function saveFitnessProfile(profile, writeProfile) {
    const errors = validateProfileDraft(profile);
    if (errors.length) return { errors, profile: null };
    return { errors: [], profile: await writeProfile(profile) };
}

export async function loadWeeklyPlans(readPlans, status = "") {
    return readPlans(status ? { status } : {});
}

export async function loadWeeklyPlan(readPlan, id) {
    return readPlan(id);
}

export async function saveWeeklyPlan(plan, id, { createPlan, updatePlan }) {
    const errors = validatePlanDraft(plan);
    if (errors.length) return { errors, plan: null };
    const savedPlan = id ? await updatePlan(id, plan) : await createPlan(plan);
    return { errors: [], plan: savedPlan };
}

export function calculateCompletionProgress(plan, completions = new Map()) {
    const exercises = (plan?.days || []).flatMap((day) => day.exercises || []);
    const completed = exercises.filter((exercise) => completions.has(exercise.id)).length;
    const total = exercises.length;
    return {
        total,
        completed,
        pending: total - completed,
        percentage: total ? Math.round(completed / total * 100) : 0
    };
}

export function completionMapFromPlan(plan) {
    const completions = new Map();
    for (const exercise of (plan?.days || []).flatMap((day) => day.exercises || [])) {
        if (exercise?.id && exercise.completion) completions.set(exercise.id, exercise.completion);
    }
    return completions;
}

export async function runCompletionAction(pendingIds, id, action) {
    return runExclusiveAction(pendingIds, id, action);
}

export async function runExclusiveAction(pendingIds, id, action) {
    if (pendingIds.has(id)) return { duplicate: true };
    pendingIds.add(id);
    try {
        return { duplicate: false, result: await action() };
    } finally {
        pendingIds.delete(id);
    }
}

export function findMatchingAnalyzerWorkouts(workouts, exerciseId) {
    return (Array.isArray(workouts) ? workouts : []).filter((workout) => workout?.exercise === exerciseId && typeof workout.id === "string");
}

export async function saveExerciseCompletion(api, planId, plannedExerciseId, options, completionRecords = null) {
    const completion = await api(planId, plannedExerciseId, options);
    if (completionRecords instanceof Map && completion && typeof completion === "object") {
        completionRecords.set(plannedExerciseId, completion);
    }
    return completion;
}

export async function removeExerciseCompletion(api, planId, plannedExerciseId, completionRecords = null) {
    const deleted = await api(planId, plannedExerciseId);
    if (deleted === true && completionRecords instanceof Map) completionRecords.delete(plannedExerciseId);
    return deleted;
}
