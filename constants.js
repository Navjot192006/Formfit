export const SMOOTHING_FACTOR = 0.4;

export const VISIBILITY_GOOD = 0.7;

export const VISIBILITY_ACCEPTABLE = 0.5;

export const SIDE_VIEW_VISIBILITY_THRESHOLD = 0.5;

import exerciseConfig from "./exercise-config.json" with { type: "json" };

export const EXERCISES = exerciseConfig.exercises;
export const EXERCISE_IDS = EXERCISES.map(({ id }) => id);
export const EXERCISE_NAMES = Object.fromEntries(EXERCISES.map(({ id, name }) => [id, name]));
