"use strict";

const DIETARY_PREFERENCES = new Set(["vegetarian", "eggetarian", "non-vegetarian", "vegan"]);
const FITNESS_GOALS = new Set(["muscle-gain", "fat-loss", "general-fitness", "strength", "endurance", "flexibility"]);
const ALLERGENS = new Set([
    "peanuts", "tree-nuts", "milk", "eggs", "fish", "shellfish", "soy", "wheat", "gluten", "sesame"
]);
const REQUIRED_MEALS = ["breakfast", "lunch", "evening-snack", "dinner"];
const MEAL_ORDER = ["breakfast", "mid-morning-snack", "lunch", "evening-snack", "dinner"];
const FOOD_FIELDS = new Set(["foodName", "servingSize", "calories", "proteinG", "carbohydratesG", "fatG", "allergens"]);
const RULE_MEALS = {
    breakfast: [
        [{ foodName: "Vegetable poha", servingSize: "1 medium bowl (250 g)", calories: 350, proteinG: 8, carbohydratesG: 60, fatG: 8, allergens: [] }],
        [{ foodName: "Idli with sambar", servingSize: "3 idli with 1 bowl sambar (300 g)", calories: 360, proteinG: 14, carbohydratesG: 65, fatG: 4, allergens: [] }],
        [{ foodName: "Besan chilla", servingSize: "2 medium pieces (180 g)", calories: 320, proteinG: 16, carbohydratesG: 35, fatG: 12, allergens: [] }],
        [{ foodName: "Egg bhurji", servingSize: "2 eggs (150 g)", calories: 300, proteinG: 20, carbohydratesG: 8, fatG: 20, allergens: ["eggs"] }]
    ],
    "mid-morning-snack": [
        [{ foodName: "Seasonal fruit bowl", servingSize: "1 bowl (200 g)", calories: 150, proteinG: 2, carbohydratesG: 35, fatG: 1, allergens: [] }],
        [{ foodName: "Roasted chana", servingSize: "1 small bowl (40 g)", calories: 180, proteinG: 10, carbohydratesG: 30, fatG: 3, allergens: [] }],
        [{ foodName: "Plain curd", servingSize: "1 small bowl (150 g)", calories: 150, proteinG: 8, carbohydratesG: 12, fatG: 6, allergens: ["milk"] }]
    ],
    lunch: [
        [
            { foodName: "Rajma curry", servingSize: "1 bowl (200 g)", calories: 320, proteinG: 18, carbohydratesG: 45, fatG: 8, allergens: [] },
            { foodName: "Steamed basmati rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ],
        [
            { foodName: "Paneer curry", servingSize: "1 bowl (180 g)", calories: 330, proteinG: 20, carbohydratesG: 15, fatG: 22, allergens: ["milk"] },
            { foodName: "Jeera rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ],
        [
            { foodName: "Chicken curry", servingSize: "1 bowl (180 g)", calories: 330, proteinG: 32, carbohydratesG: 8, fatG: 18, allergens: [] },
            { foodName: "Brown rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ],
        [
            { foodName: "Fish curry", servingSize: "1 bowl (180 g)", calories: 320, proteinG: 30, carbohydratesG: 8, fatG: 16, allergens: ["fish"] },
            { foodName: "Lemon rice", servingSize: "1 bowl (180 g)", calories: 260, proteinG: 5, carbohydratesG: 50, fatG: 5, allergens: [] }
        ],
        [
            { foodName: "Tofu curry", servingSize: "1 bowl (180 g)", calories: 300, proteinG: 24, carbohydratesG: 15, fatG: 16, allergens: ["soy"] },
            { foodName: "Steamed millet", servingSize: "1 bowl (180 g)", calories: 230, proteinG: 6, carbohydratesG: 44, fatG: 3, allergens: [] }
        ]
    ],
    "evening-snack": [
        [{ foodName: "Banana", servingSize: "1 medium fruit (120 g)", calories: 105, proteinG: 1, carbohydratesG: 27, fatG: 0, allergens: [] },
            { foodName: "Roasted makhana", servingSize: "1 bowl (30 g)", calories: 150, proteinG: 4, carbohydratesG: 24, fatG: 5, allergens: [] }],
        [{ foodName: "Sprouted moong chaat", servingSize: "1 bowl (180 g)", calories: 220, proteinG: 14, carbohydratesG: 35, fatG: 3, allergens: [] }],
        [{ foodName: "Buttermilk", servingSize: "1 glass (250 ml)", calories: 100, proteinG: 6, carbohydratesG: 10, fatG: 4, allergens: ["milk"] },
            { foodName: "Roasted sweet potato", servingSize: "1 medium piece (150 g)", calories: 160, proteinG: 3, carbohydratesG: 36, fatG: 0, allergens: [] }]
    ],
    dinner: [
        [
            { foodName: "Masoor dal", servingSize: "1 bowl (200 g)", calories: 250, proteinG: 15, carbohydratesG: 34, fatG: 6, allergens: [] },
            { foodName: "Steamed millet", servingSize: "1 bowl (180 g)", calories: 230, proteinG: 6, carbohydratesG: 44, fatG: 3, allergens: [] }
        ],
        [
            { foodName: "Chickpea curry", servingSize: "1 bowl (200 g)", calories: 340, proteinG: 16, carbohydratesG: 48, fatG: 10, allergens: [] },
            { foodName: "Plain rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ],
        [
            { foodName: "Palak paneer", servingSize: "1 bowl (200 g)", calories: 330, proteinG: 20, carbohydratesG: 18, fatG: 20, allergens: ["milk"] },
            { foodName: "Steamed rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ],
        [
            { foodName: "Chicken tikka", servingSize: "1 plate (180 g)", calories: 340, proteinG: 38, carbohydratesG: 8, fatG: 16, allergens: [] },
            { foodName: "Cumin rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ],
        [
            { foodName: "Egg curry", servingSize: "2 eggs with gravy (200 g)", calories: 320, proteinG: 20, carbohydratesG: 12, fatG: 20, allergens: ["eggs"] },
            { foodName: "Steamed rice", servingSize: "1 bowl (180 g)", calories: 250, proteinG: 5, carbohydratesG: 53, fatG: 2, allergens: [] }
        ]
    ]
};

function dietPlanSchema() {
    return {
        type: "object",
        additionalProperties: false,
        properties: {
            meals: {
                type: "array",
                minItems: 4,
                maxItems: 5,
                items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        mealType: { type: "string", enum: MEAL_ORDER },
                        foods: {
                            type: "array",
                            minItems: 1,
                            maxItems: 6,
                            items: {
                                type: "object",
                                additionalProperties: false,
                                properties: {
                                    foodName: { type: "string" },
                                    servingSize: { type: "string" },
                                    calories: { type: "integer", minimum: 1, maximum: 1500 },
                                    proteinG: { type: "number", minimum: 0, maximum: 100 },
                                    carbohydratesG: { type: "number", minimum: 0, maximum: 200 },
                                    fatG: { type: "number", minimum: 0, maximum: 100 },
                                    allergens: { type: "array", items: { type: "string", enum: [...ALLERGENS] } }
                                },
                                required: ["foodName", "servingSize", "calories", "proteinG", "carbohydratesG", "fatG", "allergens"]
                            }
                        }
                    },
                    required: ["mealType", "foods"]
                }
            }
        },
        required: ["meals"]
    };
}

function dietPlanInstructions() {
    return [
        "Create a one-day Indian meal plan preview using the supplied fitness goal and explicit dietary preference.",
        "Use familiar Indian foods and practical serving sizes. Do not assume vegetarian or non-vegetarian preferences.",
        "Include breakfast, lunch, evening snack, and dinner; a mid-morning snack is optional.",
        "Respect the supplied allergy list completely. List every known allergen present in each food.",
        "Do not include medical, disease-specific, treatment, supplement, or extreme weight-loss advice.",
        "Nutrition values are approximate estimates for the stated serving, not personalized targets. Do not set a calorie target.",
        "Do not invent body weight, age, dietary history, or other profile information.",
        "Return only the requested JSON object and do not add any fields."
    ].join(" ");
}

function buildDietPlanInput(profile, preferences) {
    return {
        fitnessGoal: profile.fitnessGoal,
        dietaryPreference: preferences.dietaryPreference,
        allergies: preferences.allergies,
        nutritionContext: "No body weight or personal calorie target is available. Estimate nutrients only for listed food servings."
    };
}

function validateDietaryPreferences(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { error: "Dietary preferences are required. Choose a dietary preference and state known allergies (use an empty list if none)." };
    }
    if (Object.keys(value).some((key) => !["dietaryPreference", "allergies"].includes(key))) {
        return { error: "Provide only dietaryPreference and allergies for this preview." };
    }
    if (!Object.hasOwn(value, "dietaryPreference") || !Object.hasOwn(value, "allergies")) {
        return { error: "Dietary preferences are required. Choose a dietary preference and state known allergies (use an empty list if none)." };
    }
    if (!DIETARY_PREFERENCES.has(value.dietaryPreference)) {
        return { error: "Choose vegetarian, eggetarian, non-vegetarian, or vegan." };
    }
    if (!Array.isArray(value.allergies) || value.allergies.length > ALLERGENS.size ||
        value.allergies.some((item) => typeof item !== "string" || !ALLERGENS.has(item)) ||
        new Set(value.allergies).size !== value.allergies.length) {
        return { error: "List supported allergies, or send an empty list to report none." };
    }
    return { value: { dietaryPreference: value.dietaryPreference, allergies: [...value.allergies].sort() } };
}

function foodNameFlags(foodName) {
    const name = foodName.toLocaleLowerCase("en");
    const has = (terms) => terms.some((term) => name.includes(term));
    return {
        meat: has(["chicken", "mutton", "lamb", "goat", "beef", "pork", "turkey"]),
        fish: has(["fish", "salmon", "tuna", "rohu", "pomfret", "sardine"]),
        shellfish: has(["prawn", "shrimp", "crab", "lobster"]),
        egg: has(["egg", "omelette", "omelet"]),
        animalProduct: has(["milk", "dairy", "paneer", "curd", "yogurt", "yoghurt", "ghee", "butter", "cheese", "cream", "whey", "honey"]),
        allergenTerms: {
            peanuts: has(["peanut", "groundnut"]),
            "tree-nuts": has(["almond", "cashew", "pistachio", "walnut", "pecan", "hazelnut", "mixed nuts"]),
            milk: has(["milk", "dairy", "paneer", "curd", "yogurt", "yoghurt", "ghee", "butter", "cheese", "cream", "whey"]),
            eggs: has(["egg", "omelette", "omelet"]),
            fish: has(["fish", "salmon", "tuna", "rohu", "pomfret", "sardine"]),
            shellfish: has(["prawn", "shrimp", "crab", "lobster"]),
            soy: has(["soy", "soya", "tofu"]),
            wheat: has(["wheat", "roti", "chapati", "atta", "naan", "paratha"]),
            gluten: has(["wheat", "roti", "chapati", "atta", "naan", "paratha", "barley", "rye"]),
            sesame: has(["sesame", "til", "tahini"])
        }
    };
}

function textField(value, field, maxLength) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength &&
        !/[<>\u0000-\u001f]/u.test(value);
}

function validateFood(food, preferences) {
    if (!food || typeof food !== "object" || Array.isArray(food) ||
        Object.keys(food).some((key) => !FOOD_FIELDS.has(key)) ||
        [...FOOD_FIELDS].some((key) => !Object.hasOwn(food, key))) return null;
    if (!textField(food.foodName, "foodName", 80) || !textField(food.servingSize, "servingSize", 80) ||
        !/(\d|\bone\b|\btwo\b|\bhalf\b|\bquarter\b)/iu.test(food.servingSize)) return null;
    if (!Number.isInteger(food.calories) || food.calories < 1 || food.calories > 1500 ||
        !Number.isFinite(food.proteinG) || food.proteinG < 0 || food.proteinG > 100 ||
        !Number.isFinite(food.carbohydratesG) || food.carbohydratesG < 0 || food.carbohydratesG > 200 ||
        !Number.isFinite(food.fatG) || food.fatG < 0 || food.fatG > 100) return null;
    if (!Array.isArray(food.allergens) || food.allergens.some((item) => typeof item !== "string" || !ALLERGENS.has(item)) ||
        new Set(food.allergens).size !== food.allergens.length) return null;

    const flags = foodNameFlags(food.foodName);
    const preference = preferences.dietaryPreference;
    if ((preference === "vegetarian" || preference === "vegan") && (flags.meat || flags.fish || flags.shellfish || flags.egg)) return null;
    if (preference === "eggetarian" && (flags.meat || flags.fish || flags.shellfish)) return null;
    if (preference === "vegan" && flags.animalProduct) return null;
    for (const allergy of preferences.allergies) {
        if (flags.allergenTerms[allergy] || food.allergens.includes(allergy)) return null;
    }
    for (const [allergen, present] of Object.entries(flags.allergenTerms)) {
        if (present && !food.allergens.includes(allergen)) return null;
    }

    // Calories should be broadly consistent with the reported macronutrients.
    const macroCalories = (food.proteinG * 4) + (food.carbohydratesG * 4) + (food.fatG * 9);
    if (Math.abs(food.calories - macroCalories) > Math.max(45, macroCalories * 0.35)) return null;
    return {
        foodName: food.foodName.trim(),
        servingSize: food.servingSize.trim(),
        calories: food.calories,
        proteinG: Math.round(food.proteinG * 10) / 10,
        carbohydratesG: Math.round(food.carbohydratesG * 10) / 10,
        fatG: Math.round(food.fatG * 10) / 10,
        allergens: [...food.allergens].sort()
    };
}

function validateDietPlan(value, preferences) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((key) => key !== "meals") || !Array.isArray(value.meals)) return null;
    if (value.meals.length < 4 || value.meals.length > 5) return null;
    const mealTypes = value.meals.map((meal) => meal?.mealType);
    if (REQUIRED_MEALS.some((meal) => !mealTypes.includes(meal)) ||
        new Set(mealTypes).size !== mealTypes.length ||
        mealTypes.some((meal) => !MEAL_ORDER.includes(meal)) ||
        mealTypes.some((meal, index) => MEAL_ORDER.indexOf(meal) <= (index ? MEAL_ORDER.indexOf(mealTypes[index - 1]) : -1))) return null;

    const seenFoods = new Set();
    const meals = [];
    for (const meal of value.meals) {
        if (!meal || typeof meal !== "object" || Array.isArray(meal) ||
            Object.keys(meal).some((key) => !["mealType", "foods"].includes(key)) ||
            !Array.isArray(meal.foods) || meal.foods.length < 1 || meal.foods.length > 6) return null;
        const foods = [];
        for (const inputFood of meal.foods) {
            const food = validateFood(inputFood, preferences);
            if (!food) return null;
            const normalized = food.foodName.toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
            if (seenFoods.has(normalized)) return null;
            seenFoods.add(normalized);
            foods.push(food);
        }
        meals.push({ mealType: meal.mealType, foods });
    }
    if (meals.reduce((count, meal) => count + meal.foods.length, 0) > 24) return null;
    const nutrition = meals.flatMap((meal) => meal.foods).reduce((total, food) => ({
        calories: total.calories + food.calories,
        proteinG: total.proteinG + food.proteinG,
        carbohydratesG: total.carbohydratesG + food.carbohydratesG,
        fatG: total.fatG + food.fatG
    }), { calories: 0, proteinG: 0, carbohydratesG: 0, fatG: 0 });
    if (nutrition.calories < 1200 || nutrition.calories > 5000) return null;
    return {
        period: "one-day",
        meals,
        nutrition: {
            calories: nutrition.calories,
            proteinG: Math.round(nutrition.proteinG * 10) / 10,
            carbohydratesG: Math.round(nutrition.carbohydratesG * 10) / 10,
            fatG: Math.round(nutrition.fatG * 10) / 10,
            isEstimate: true,
            label: "Estimated intake from the listed servings; not a personal calorie or nutrition target."
        }
    };
}

function generateRuleBasedDietPlan(profile, preferences, catalog = RULE_MEALS) {
    if (!profile || !FITNESS_GOALS.has(profile.fitnessGoal) || !DIETARY_PREFERENCES.has(preferences?.dietaryPreference) ||
        !Array.isArray(preferences.allergies) || preferences.allergies.some((allergy) => !ALLERGENS.has(allergy))) {
        throw new Error("The profile or dietary preferences are not supported.");
    }
    const mealOptions = MEAL_ORDER.map((mealType) => {
        const options = catalog[mealType];
        if (!Array.isArray(options) || !options.length) throw new Error("No safe meal options are available for this plan.");
        const preferredFirst = options.slice().sort((first, second) => {
            const foodNames = (option) => option.flatMap(({ foodName }) => foodName.toLowerCase());
            const preferenceScore = (option) => {
                const names = foodNames(option).join(" ");
                if (preferences.dietaryPreference === "non-vegetarian" && mealType === "lunch") return /chicken|fish/.test(names) ? -1 : 0;
                if (preferences.dietaryPreference === "eggetarian" && mealType === "breakfast") return /egg/.test(names) ? -1 : 0;
                return 0;
            };
            return preferenceScore(first) - preferenceScore(second);
        });
        return preferredFirst;
    });
    const meals = [];
    let approved = null;
    function search(index) {
        if (approved) return;
        if (index === MEAL_ORDER.length) {
            const candidate = validateDietPlan({ meals }, preferences);
            if (candidate) approved = candidate;
            return;
        }
        for (const foods of mealOptions[index]) {
            meals.push({ mealType: MEAL_ORDER[index], foods: structuredClone(foods) });
            search(index + 1);
            meals.pop();
            if (approved) return;
        }
    }
    search(0);
    if (!approved) throw new Error("No safe meal plan matches the supplied dietary preference and allergies.");
    return approved;
}

module.exports = {
    ALLERGENS,
    DIETARY_PREFERENCES,
    buildDietPlanInput,
    dietPlanInstructions,
    dietPlanSchema,
    generateRuleBasedDietPlan,
    validateDietPlan,
    validateDietaryPreferences
};
