"use strict";

const { exercises: EXERCISES } = require("../exercise-library.json");

const DIFFICULTY_LEVEL = { beginner: 0, intermediate: 1, advanced: 2 };
const MAX_EXERCISES_PER_DAY = 6;
const MAX_SESSION_BUFFER_SECONDS = 300;
const EXPERIENCE_SET_LIMIT = { beginner: 3, intermediate: 4, advanced: 5 };
const WEEKDAY_NUMBERS = [0, 1, 2, 3, 4, 5, 6];
const FITNESS_GOAL_LABELS = {
    "muscle-gain": "Muscle gain",
    "fat-loss": "Fat loss",
    "general-fitness": "General fitness",
    strength: "Strength",
    endurance: "Endurance",
    flexibility: "Flexibility"
};
const GOAL_EXERCISE_TYPES = {
    "muscle-gain": { strength: 5, hold: 2, cardio: 0, flexibility: 0 },
    "fat-loss": { cardio: 5, strength: 3, hold: 1, flexibility: 0 },
    "general-fitness": { strength: 3, cardio: 2, hold: 2, flexibility: 1 },
    strength: { strength: 5, hold: 1, cardio: 0, flexibility: 0 },
    endurance: { cardio: 5, hold: 3, strength: 2, flexibility: 0 },
    flexibility: { flexibility: 5, hold: 2, strength: 1, cardio: 0 }
};
const EQUIPMENT_VALUES = new Set(["bodyweight", "dumbbells", "barbell", "resistance-bands", "gym-machines", "kettlebells"]);

function assertSupportedRuleProfile(profile) {
    if (!profile || !Object.hasOwn(FITNESS_GOAL_LABELS, profile.fitnessGoal)) throw new Error("The saved fitness goal is unsupported.");
    if (!Object.hasOwn(DIFFICULTY_LEVEL, profile.experienceLevel)) throw new Error("The saved experience level is unsupported.");
    if (!Array.isArray(profile.equipment) || profile.equipment.some((item) => !EQUIPMENT_VALUES.has(item))) {
        throw new Error("The saved equipment selection is unsupported.");
    }
    if (!Number.isInteger(profile.workoutDays) || profile.workoutDays < 2 || profile.workoutDays > 6) {
        throw new Error("The saved workout frequency is unsupported.");
    }
    if (![15, 30, 45, 60, 90].includes(profile.durationMinutes)) throw new Error("The saved session duration is unsupported.");
    for (const field of ["preferredExerciseIds", "avoidedExerciseIds"]) {
        if (!Array.isArray(profile[field]) || profile[field].some((id) => typeof id !== "string" || !EXERCISES.some((exercise) => exercise.id === id))) {
            throw new Error("The saved exercise preferences are unsupported.");
        }
    }
    if (profile.preferredExerciseIds.some((id) => profile.avoidedExerciseIds.includes(id))) {
        throw new Error("A saved exercise cannot be both preferred and avoided.");
    }
    if (!new Set(["", "home", "gym"]).has(profile.setting)) throw new Error("The saved workout setting is unsupported.");
}

function ruleCandidateScore(exercise, profile) {
    const typeScore = GOAL_EXERCISE_TYPES[profile.fitnessGoal]?.[exercise.exerciseType] || 0;
    const preferred = profile.preferredExerciseIds?.includes(exercise.id) ? 100 : 0;
    return preferred + typeScore;
}

function ruleWeekdaySchedule(workoutDays) {
    const schedules = {
        2: [1, 4],
        3: [1, 3, 5],
        4: [0, 1, 3, 5],
        5: [0, 1, 3, 4, 6],
        6: [0, 1, 2, 4, 5, 6]
    };
    return schedules[workoutDays];
}

function generateRuleBasedExercisePlan(profile, startDate, catalog = EXERCISES) {
    assertSupportedRuleProfile(profile);
    const candidates = getCompatibleExercises(profile, catalog)
        .slice()
        .sort((first, second) => ruleCandidateScore(second, profile) - ruleCandidateScore(first, profile) || first.id.localeCompare(second.id));
    if (!candidates.length) throw new Error("No exercises match the saved equipment and experience level.");

    const workoutDays = ruleWeekdaySchedule(profile.workoutDays);
    const scheduled = new Map();
    const used = new Set();
    const overlaps = (first, second) => (first.primaryMuscles || []).some((muscle) => (second.primaryMuscles || []).includes(muscle));
    function assignAnchor(index) {
        if (index === workoutDays.length) {
            const dayIndexes = new Set(workoutDays);
            for (let day = 0; day < 7; day += 1) {
                const next = (day + 1) % 7;
                if (dayIndexes.has(day) && dayIndexes.has(next) && overlaps(scheduled.get(day), scheduled.get(next))) return false;
            }
            return true;
        }
        const day = workoutDays[index];
        for (const exercise of candidates) {
            if (used.has(exercise.id)) continue;
            const previousWorkoutDay = workoutDays[index - 1];
            if (previousWorkoutDay !== undefined && previousWorkoutDay === day - 1 && overlaps(scheduled.get(previousWorkoutDay), exercise)) continue;
            const nextWorkoutDay = workoutDays[index + 1];
            if (nextWorkoutDay !== undefined && nextWorkoutDay === day + 1 && scheduled.has(nextWorkoutDay) &&
                overlaps(exercise, scheduled.get(nextWorkoutDay))) continue;
            scheduled.set(day, exercise);
            used.add(exercise.id);
            if (assignAnchor(index + 1)) return true;
            used.delete(exercise.id);
            scheduled.delete(day);
        }
        return false;
    }
    if (!assignAnchor(0)) throw new Error("The available exercises cannot safely support this weekly schedule. Update your equipment, experience, or workout frequency.");

    const setCount = { beginner: 2, intermediate: 3, advanced: 4 }[profile.experienceLevel];
    const sessionExerciseLimit = profile.durationMinutes <= 15 ? 1 : profile.durationMinutes <= 30 ? 2 : profile.durationMinutes <= 60 ? 3 : 4;
    const targetReps = {
        "muscle-gain": 10, "fat-loss": 12, "general-fitness": 10,
        strength: 6, endurance: 14, flexibility: 10
    }[profile.fitnessGoal];
    const targetDuration = { "muscle-gain": 25, "fat-loss": 40, "general-fitness": 30, strength: 25, endurance: 45, flexibility: 35 }[profile.fitnessGoal];
    const restSeconds = { "muscle-gain": 75, "fat-loss": 45, "general-fitness": 60, strength: 90, endurance: 45, flexibility: 30 }[profile.fitnessGoal];
    const dayTitles = new Map();
    const planDays = WEEKDAY_NUMBERS.map((dayOfWeek) => {
        const anchor = scheduled.get(dayOfWeek);
        if (!anchor) return { dayOfWeek, isRestDay: true, title: "Rest and recover", sortOrder: dayOfWeek, exercises: [] };
        const focusMuscles = new Set(anchor.primaryMuscles || []);
        const sameFocus = candidates.filter((exercise) => !used.has(exercise.id) &&
            (exercise.primaryMuscles || []).length > 0 && (exercise.primaryMuscles || []).every((muscle) => focusMuscles.has(muscle)));
        const selected = [anchor];
        for (const exercise of sameFocus) {
            if (selected.length >= sessionExerciseLimit) break;
            selected.push(exercise);
            used.add(exercise.id);
        }
        const exercises = selected.map((exercise, sortOrder) => ({
            exerciseId: exercise.id,
            sortOrder,
            sets: Math.min(setCount, EXPERIENCE_SET_LIMIT[profile.experienceLevel]),
            reps: exercise.trackingMode === "reps" ? Math.max(1, Math.min(30, targetReps || exercise.defaultReps || 10)) : null,
            durationSeconds: exercise.trackingMode === "duration" ? Math.max(5, Math.min(1800, targetDuration)) : null,
            restSeconds: Math.max(0, Math.min(300, restSeconds ?? exercise.defaultRestSeconds ?? 60)),
            notes: exercise.formCues?.[0] || exercise.description || "Move with control and use a comfortable range."
        }));
        // Keep the prescribed work within the same session-duration boundary used by AI drafts.
        while (exercises.length > 1 && exercises.reduce((total, item) => total + exerciseDurationSeconds(item), 0) > profile.durationMinutes * 60 + MAX_SESSION_BUFFER_SECONDS) {
            const removed = exercises.pop();
            used.delete(removed.exerciseId);
        }
        const label = [...focusMuscles].map((muscle) => muscle.replace(/\b\w/g, (character) => character.toUpperCase())).join(" & ");
        dayTitles.set(dayOfWeek, label ? `${label} session` : "Workout session");
        return { dayOfWeek, isRestDay: false, title: dayTitles.get(dayOfWeek).slice(0, 40), sortOrder: dayOfWeek, exercises };
    });

    const goalLabel = FITNESS_GOAL_LABELS[profile.fitnessGoal];
    return {
        name: `${goalLabel} training week`,
        notes: `A built-in ${goalLabel.toLowerCase()} draft using your saved equipment and experience. Keep the rest days for recovery and adjust the effort to a comfortable level.`,
        days: planDays
    };
}

function getCompatibleExercises(profile, catalog = EXERCISES) {
    const allowedEquipment = new Set(Array.isArray(profile?.equipment) ? profile.equipment : []);
    const maxDifficulty = DIFFICULTY_LEVEL[profile?.experienceLevel];
    if (!allowedEquipment.size || maxDifficulty === undefined) return [];
    const avoided = new Set(profile.avoidedExerciseIds || []);
    return catalog.filter((exercise) =>
        !avoided.has(exercise.id) &&
        DIFFICULTY_LEVEL[exercise.difficulty] <= maxDifficulty &&
        Array.isArray(exercise.equipment) && exercise.equipment.some((item) => allowedEquipment.has(item))
    );
}

function exercisePlanSchema(candidates) {
    const exerciseIds = candidates.map(({ id }) => id);
    const nullableInteger = (minimum, maximum) => ({
        anyOf: [
            { type: "integer", minimum, maximum },
            { type: "null" }
        ]
    });
    const exercise = {
        type: "object",
        additionalProperties: false,
        properties: {
            exerciseId: { type: "string", enum: exerciseIds },
            sortOrder: { type: "integer", minimum: 0, maximum: MAX_EXERCISES_PER_DAY - 1 },
            sets: { type: "integer", minimum: 1, maximum: 5 },
            reps: nullableInteger(1, 30),
            durationSeconds: nullableInteger(5, 1800),
            restSeconds: { type: "integer", minimum: 0, maximum: 300 },
            notes: { type: "string" }
        },
        required: ["exerciseId", "sortOrder", "sets", "reps", "durationSeconds", "restSeconds", "notes"]
    };
    return {
        type: "object",
        additionalProperties: false,
        properties: {
            name: { type: "string" },
            notes: { type: "string" },
            days: {
                type: "array",
                items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        dayOfWeek: { type: "integer", enum: WEEKDAY_NUMBERS },
                        isRestDay: { type: "boolean" },
                        title: { type: "string" },
                        sortOrder: { type: "integer", minimum: 0, maximum: 6 },
                        exercises: { type: "array", items: exercise }
                    },
                    required: ["dayOfWeek", "isRestDay", "title", "sortOrder", "exercises"]
                }
            }
        },
        required: ["name", "notes", "days"]
    };
}

function exercisePlanInstructions() {
    return [
        "Create a general fitness weekly exercise plan draft, not medical advice.",
        "Return only the requested structured JSON. Use only exercise IDs in the supplied catalog.",
        "Return all seven weekday entries exactly once (dayOfWeek 0 is Sunday through 6 Saturday).",
        "Create exactly the requested number of workout days; every other day is a rest day with an empty exercises array.",
        "Choose exercises only from the filtered catalog, respect equipment and difficulty, and never choose an avoided exercise.",
        "Use each exercise ID at most once in the week. Leave at least one calendar day between workouts that target the same primary muscle groups.",
        "Use reps and durationSeconds according to each exercise trackingMode: reps mode requires a reps number and null durationSeconds; duration mode requires a durationSeconds number and null reps.",
        "Keep sets conservative for the stated experience level and the total estimated work within the requested session duration.",
        "Use the plan notes to explain the weekly balance, day titles to state each session focus or rest, and exercise notes for a short practical cue.",
        "Do not add user identifiers, health assumptions, body measurements, medical claims, or extra JSON fields."
    ].join(" ");
}

function buildExercisePlanInput(profile, candidates, startDate) {
    return {
        profile: {
            fitnessGoal: profile.fitnessGoal,
            experienceLevel: profile.experienceLevel,
            equipment: profile.equipment,
            setting: profile.setting,
            workoutDays: profile.workoutDays,
            durationMinutes: profile.durationMinutes,
            preferredExerciseIds: profile.preferredExerciseIds,
            avoidedExerciseIds: profile.avoidedExerciseIds
        },
        startDate,
        exerciseCatalog: candidates.map((exercise) => ({
            id: exercise.id,
            name: exercise.name,
            equipment: exercise.equipment,
            difficulty: exercise.difficulty,
            primaryMuscles: exercise.primaryMuscles,
            secondaryMuscles: exercise.secondaryMuscles,
            exerciseType: exercise.exerciseType,
            trackingMode: exercise.trackingMode,
            defaultSets: exercise.defaultSets,
            defaultReps: exercise.defaultReps ?? null,
            defaultRestSeconds: exercise.defaultRestSeconds,
            formCues: exercise.formCues || [],
            safetyNotes: exercise.safetyNotes || []
        }))
    };
}

function exerciseDurationSeconds(exercise) {
    const perSet = exercise.reps === null ? exercise.durationSeconds : exercise.reps * 3;
    return (perSet * exercise.sets) + (exercise.restSeconds * Math.max(0, exercise.sets - 1));
}

function validateGeneratedPlanRules(plan, profile, catalog = EXERCISES) {
    const errors = [];
    if (!Array.isArray(plan?.days) || plan.days.length !== 7) return ["Plan must contain seven weekday entries."];
    const daysByNumber = new Map(plan.days.map((day) => [day.dayOfWeek, day]));
    const workoutDays = plan.days.filter((day) => day.isRestDay === false);
    if (daysByNumber.size !== 7 || WEEKDAY_NUMBERS.some((day) => !daysByNumber.has(day))) {
        errors.push("Each weekday must appear exactly once.");
    }
    if (workoutDays.length !== profile.workoutDays) errors.push("Workout frequency must match the fitness profile.");
    const catalogById = new Map(catalog.map((exercise) => [exercise.id, exercise]));
    const eligibleIds = new Set(getCompatibleExercises(profile, catalog).map(({ id }) => id));
    const usedExercises = new Set();
    const primaryMusclesByDay = new Map();
    const maxSets = EXPERIENCE_SET_LIMIT[profile.experienceLevel];

    for (const day of plan.days) {
        if (!Array.isArray(day.exercises)) continue;
        if (day.isRestDay && day.exercises.length) errors.push("Rest days cannot contain exercises.");
        if (!day.isRestDay && day.exercises.length === 0) errors.push("Every workout day needs at least one exercise.");
        if (day.exercises.length > MAX_EXERCISES_PER_DAY) errors.push("A workout day has too many exercises.");
        const primaryMuscles = new Set();
        let estimatedSeconds = 0;
        for (const exercise of day.exercises) {
            const entry = catalogById.get(exercise.exerciseId);
            if (!entry || !eligibleIds.has(exercise.exerciseId)) {
                errors.push("An exercise is unsupported by the user's equipment or experience level.");
                continue;
            }
            if (usedExercises.has(exercise.exerciseId)) errors.push("An exercise cannot be repeated in the same weekly draft.");
            usedExercises.add(exercise.exerciseId);
            if (exercise.sets > maxSets) errors.push("Sets exceed the conservative limit for this experience level.");
            if (entry.trackingMode === "reps" && (exercise.reps === null || exercise.durationSeconds !== null)) {
                errors.push("Repetition-based exercises must use reps only.");
            }
            if (entry.trackingMode === "duration" && (exercise.durationSeconds === null || exercise.reps !== null)) {
                errors.push("Timed exercises must use duration only.");
            }
            if (typeof exercise.notes !== "string" || !exercise.notes.trim() || exercise.notes.length > 200) {
                errors.push("Every planned exercise needs a short explanation or cue.");
            }
            estimatedSeconds += exerciseDurationSeconds(exercise);
            for (const muscle of entry.primaryMuscles || []) primaryMuscles.add(muscle);
        }
        primaryMusclesByDay.set(day.dayOfWeek, primaryMuscles);
        if (!day.isRestDay && estimatedSeconds > profile.durationMinutes * 60 + MAX_SESSION_BUFFER_SECONDS) {
            errors.push("A workout exceeds the profile's session duration.");
        }
    }

    // Check the week as a repeating schedule, including Saturday-to-Sunday.
    for (let dayNumber = 0; dayNumber < 7; dayNumber += 1) {
        const current = daysByNumber.get(dayNumber);
        const next = daysByNumber.get((dayNumber + 1) % 7);
        if (!current || !next || current.isRestDay || next.isRestDay) continue;
        const currentMuscles = primaryMusclesByDay.get(dayNumber) || new Set();
        const nextMuscles = primaryMusclesByDay.get((dayNumber + 1) % 7) || new Set();
        if ([...currentMuscles].some((muscle) => nextMuscles.has(muscle))) {
            errors.push("Adjacent workout days cannot repeat a primary muscle group; schedule a recovery day between them.");
        }
    }
    if (typeof plan.notes !== "string" || plan.notes.trim().length < 12 || plan.notes.length > 400) {
        errors.push("Plan notes must explain the weekly recommendation in 12 to 400 characters.");
    }
    if (plan.days.some((day) => typeof day.title !== "string" || !day.title.trim() || day.title.length > 40)) {
        errors.push("Each day needs a short workout focus or rest-day title.");
    }
    return [...new Set(errors)];
}

module.exports = {
    buildExercisePlanInput,
    exercisePlanInstructions,
    exercisePlanSchema,
    assertSupportedRuleProfile,
    generateRuleBasedExercisePlan,
    getCompatibleExercises,
    validateGeneratedPlanRules
};
