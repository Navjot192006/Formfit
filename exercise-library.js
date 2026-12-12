import analyzerConfig from "./exercise-config.json" with { type: "json" };
import libraryCatalog from "./exercise-library.json" with { type: "json" };

export const LIBRARY_CATEGORIES = [
    "chest", "back", "shoulders", "biceps", "triceps", "legs",
    "glutes", "core", "full-body", "cardio", "flexibility"
];

export const LIBRARY_EQUIPMENT = [
    "bodyweight", "dumbbells", "barbell", "resistance-bands", "gym-machines", "kettlebells"
];

export const LIBRARY_DIFFICULTIES = ["beginner", "intermediate", "advanced"];

export const LIBRARY_EXERCISE_TYPES = ["strength", "cardio", "flexibility", "hold"];

const analyzerById = new Map(analyzerConfig.exercises.map((exercise) => [exercise.id, exercise]));

function normalizeText(value) {
    return String(value || "").trim().toLowerCase();
}

function includesIgnoreCase(haystack, needle) {
    return normalizeText(haystack).includes(needle);
}

function mergeWithAnalyzer(entry) {
    const analyzer = analyzerById.get(entry.id);
    return {
        ...entry,
        name: analyzer?.name || entry.name,
        analyzerCompatible: Boolean(analyzer),
        analyzerId: analyzer ? entry.id : null,
        cameraGuide: analyzer?.cameraGuide || null,
        image: analyzer?.image || entry.demoMedia || null,
        mode: analyzer?.mode || entry.trackingMode,
        readiness: analyzer?.readiness || null,
        demoMedia: entry.demoMedia || analyzer?.image || null
    };
}

const mergedLibrary = libraryCatalog.exercises.map(mergeWithAnalyzer);
const libraryById = new Map(mergedLibrary.map((exercise) => [exercise.id, exercise]));

export function getExerciseLibrary() {
    return mergedLibrary.slice();
}

export function getExerciseById(id) {
    return libraryById.get(id) || null;
}

export function getAnalyzerCompatibleIds() {
    return analyzerConfig.exercises.map(({ id }) => id);
}

export function isAnalyzerCompatible(id) {
    return analyzerById.has(id);
}

export function searchExercises(filters = {}) {
    const query = normalizeText(filters.query);
    const category = normalizeText(filters.category);
    const equipment = normalizeText(filters.equipment) === "no-equipment"
        ? "bodyweight"
        : normalizeText(filters.equipment);
    const difficulty = normalizeText(filters.difficulty);
    const exerciseType = normalizeText(filters.exerciseType);
    const analyzerOnly = filters.analyzerCompatible === true;
    const plannerOnly = filters.analyzerCompatible === false;

    return getExerciseLibrary().filter((exercise) => {
        if (category && exercise.category !== category) return false;
        if (equipment && !(exercise.equipment || []).includes(equipment)) return false;
        if (difficulty && exercise.difficulty !== difficulty) return false;
        if (exerciseType && exercise.exerciseType !== exerciseType) return false;
        if (analyzerOnly && !exercise.analyzerCompatible) return false;
        if (plannerOnly && exercise.analyzerCompatible) return false;
        if (!query) return true;
        const haystacks = [
            exercise.id,
            exercise.name,
            exercise.description,
            ...(exercise.primaryMuscles || []),
            ...(exercise.secondaryMuscles || []),
            ...(exercise.equipment || [])
        ];
        return haystacks.some((value) => includesIgnoreCase(value, query));
    });
}
