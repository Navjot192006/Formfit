"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
    buildDietPlanInput,
    dietPlanSchema,
    generateRuleBasedDietPlan,
    validateDietPlan,
    validateDietaryPreferences
} = require("../server/diet-plan-generator.cjs");

function food(foodName, servingSize, calories, proteinG, carbohydratesG, fatG, allergens = []) {
    return { foodName, servingSize, calories, proteinG, carbohydratesG, fatG, allergens };
}

function vegetarianPlan() {
    return {
        meals: [
            { mealType: "breakfast", foods: [food("Vegetable poha", "1 medium bowl (250 g)", 350, 8, 60, 8)] },
            { mealType: "lunch", foods: [
                food("Roti", "2 medium pieces (80 g)", 240, 8, 44, 4, ["wheat", "gluten"]),
                food("Moong dal", "1 bowl (200 g)", 240, 14, 35, 5)
            ] },
            { mealType: "evening-snack", foods: [
                food("Banana", "1 medium fruit (120 g)", 105, 1, 27, 0),
                food("Roasted chana", "1 small bowl (40 g)", 180, 10, 30, 3)
            ] },
            { mealType: "dinner", foods: [
                food("Cooked rice", "1 bowl (180 g)", 250, 5, 53, 2),
                food("Rajma", "1 bowl (200 g)", 320, 18, 45, 8)
            ] }
        ]
    };
}

test("diet preferences require an explicit diet type and allergy declaration", () => {
    assert.match(validateDietaryPreferences({}).error, /Choose a dietary preference/);
    assert.match(validateDietaryPreferences({ dietaryPreference: "vegetarian" }).error, /allergies/);
    assert.match(validateDietaryPreferences({ dietaryPreference: "unspecified", allergies: [] }).error, /Choose vegetarian/);
    assert.deepEqual(validateDietaryPreferences({ dietaryPreference: "vegetarian", allergies: [] }).value, {
        dietaryPreference: "vegetarian", allergies: []
    });
});

test("strict AI schema contains only a structured meal list and bounded estimate fields", () => {
    const schema = dietPlanSchema();
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ["meals"]);
    assert.equal(schema.properties.meals.minItems, 4);
    const meal = schema.properties.meals.items;
    assert.deepEqual(meal.required, ["mealType", "foods"]);
    assert.equal(meal.properties.foods.items.properties.calories.maximum, 1500);
    assert.equal(meal.properties.foods.items.properties.fatG.maximum, 100);
});

test("meal validator accepts a vegetarian plan and calculates approximate daily nutrition", () => {
    const preferences = { dietaryPreference: "vegetarian", allergies: [] };
    const plan = validateDietPlan(vegetarianPlan(), preferences);
    assert.ok(plan);
    assert.equal(plan.period, "one-day");
    assert.equal(plan.nutrition.isEstimate, true);
    assert.equal(plan.nutrition.calories, 1685);
    assert.equal(plan.meals.length, 4);
    assert.match(plan.nutrition.label, /not a personal calorie or nutrition target/);
});

test("meal validator respects non-vegetarian preference and rejects animal foods for vegetarian users", () => {
    const mixedPlan = vegetarianPlan();
    mixedPlan.meals[3].foods[1] = food("Chicken curry", "1 bowl (180 g)", 320, 35, 8, 16);
    assert.ok(validateDietPlan(mixedPlan, { dietaryPreference: "non-vegetarian", allergies: [] }));
    assert.equal(validateDietPlan(mixedPlan, { dietaryPreference: "vegetarian", allergies: [] }), null);
    assert.equal(validateDietPlan(mixedPlan, { dietaryPreference: "eggetarian", allergies: [] }), null);
});

test("meal validator rejects listed and detectable food allergens", () => {
    const plan = vegetarianPlan();
    plan.meals[3].foods[1] = food("Paneer curry", "1 bowl (180 g)", 320, 18, 30, 15, ["milk"]);
    assert.equal(validateDietPlan(plan, { dietaryPreference: "vegetarian", allergies: ["milk"] }), null);
    assert.ok(validateDietPlan(plan, { dietaryPreference: "vegetarian", allergies: [] }));
    plan.meals[3].foods[1].allergens = [];
    assert.equal(validateDietPlan(plan, { dietaryPreference: "vegetarian", allergies: [] }), null);
});

test("meal validator rejects malformed portions, unrealistic nutrition, duplicate meals, duplicate foods, and missing meals", () => {
    const preferences = { dietaryPreference: "vegetarian", allergies: [] };
    const invalidCases = [
        (plan) => { plan.meals[0].foods[0].servingSize = ""; },
        (plan) => { plan.meals[0].foods[0].calories = 5000; },
        (plan) => { plan.meals[0].foods[0].proteinG = 200; },
        (plan) => { plan.meals[1].mealType = "breakfast"; },
        (plan) => { plan.meals[3].foods.push(structuredClone(plan.meals[0].foods[0])); },
        (plan) => { plan.meals = plan.meals.filter(({ mealType }) => mealType !== "dinner"); }
    ];
    for (const mutate of invalidCases) {
        const plan = vegetarianPlan();
        mutate(plan);
        assert.equal(validateDietPlan(plan, preferences), null);
    }
});

test("diet model input uses only saved supported profile data and explicit request preferences", () => {
    const input = buildDietPlanInput({ fitnessGoal: "general-fitness", experienceLevel: "beginner", equipment: ["bodyweight"] }, {
        dietaryPreference: "vegan", allergies: ["peanuts"]
    });
    assert.deepEqual(input, {
        fitnessGoal: "general-fitness",
        dietaryPreference: "vegan",
        allergies: ["peanuts"],
        nutritionContext: "No body weight or personal calorie target is available. Estimate nutrients only for listed food servings."
    });
    assert.equal(Object.hasOwn(input, "weight"), false);
    assert.equal(Object.hasOwn(input, "userId"), false);
});

test("rule-based meal plan is deterministic and supports each explicit dietary preference", () => {
    const profile = { fitnessGoal: "general-fitness" };
    for (const dietaryPreference of ["vegetarian", "eggetarian", "non-vegetarian", "vegan"]) {
        const preferences = { dietaryPreference, allergies: [] };
        const first = generateRuleBasedDietPlan(profile, preferences);
        const second = generateRuleBasedDietPlan(profile, preferences);
        assert.deepEqual(first, second);
        assert.deepEqual(validateDietPlan({ meals: first.meals }, preferences), first);
        assert.equal(first.meals.length, 5);
        assert.equal(first.nutrition.isEstimate, true);
        const names = first.meals.flatMap((meal) => meal.foods.map((item) => item.foodName.toLowerCase()));
        if (dietaryPreference === "eggetarian") assert.ok(names.some((name) => name.includes("egg")));
        if (dietaryPreference === "non-vegetarian") assert.ok(names.some((name) => /chicken|fish/.test(name)));
        if (dietaryPreference === "vegan") assert.ok(!names.some((name) => /paneer|curd|milk|egg|chicken|fish/.test(name)));
    }
});

test("rule-based meal plan avoids declared allergies and fails when no safe catalog is available", () => {
    const preferences = { dietaryPreference: "vegan", allergies: ["wheat", "gluten", "soy", "sesame", "peanuts", "tree-nuts"] };
    const plan = generateRuleBasedDietPlan({ fitnessGoal: "strength" }, preferences);
    assert.deepEqual(validateDietPlan({ meals: plan.meals }, preferences), plan);
    assert.ok(plan.meals.flatMap((meal) => meal.foods).every((food) =>
        !food.allergens.some((allergen) => preferences.allergies.includes(allergen))));
    assert.throws(() => generateRuleBasedDietPlan({ fitnessGoal: "general-fitness" }, { dietaryPreference: "vegetarian", allergies: [] }, {}), /No safe meal options/);
    assert.throws(() => generateRuleBasedDietPlan({ fitnessGoal: "unsupported" }, { dietaryPreference: "vegetarian", allergies: [] }), /profile or dietary preferences/);
});