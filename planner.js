import {
    createExercisePlan,
    completePlannedExercise,
    getExercisePlan,
    getExercisePlans,
    getFitnessProfile,
    refreshCurrentUser,
    getSavedDietPlans,
    getWorkouts,
    generateDietPlan,
    generateExercisePlan,
    saveApprovedDietPlan,
    undoPlannedExerciseCompletion,
    updateExercisePlan,
    updateFitnessProfile
} from "./db.js";
import { getExerciseById, getExerciseLibrary } from "./exercise-library.js";
import {
    PLANNER_DURATIONS,
    PLANNER_EQUIPMENT,
    PLANNER_EXPERIENCE,
    PLANNER_GOALS,
    WEEKDAY_NAMES,
    buildDietRequest,
    buildPlanPayload,
    calculateCompletionProgress,
    completionMapFromPlan,
    escapePlannerHtml as escapeHtml,
    findMatchingAnalyzerWorkouts,
    loadFitnessProfile,
    loadWeeklyPlan,
    loadWeeklyPlans,
    planListState,
    plannerErrorMessage,
    removeExerciseCompletion,
    runExclusiveAction,
    saveFitnessProfile,
    saveExerciseCompletion,
    saveWeeklyPlan,
    runCompletionAction,
    validateProfileDraft
} from "./planner-data.js";
import { canAccessPlanner } from "./planner-access.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const byId = (id) => document.getElementById(id);
const library = getExerciseLibrary().slice().sort((a, b) => a.name.localeCompare(b.name));
const exerciseIds = new Set(library.map(({ id }) => id));
let selectedPlanId = null;
let fitnessProfile = null;
let activePlan = null;
const completionRecords = new Map();
const completionRequests = new Set();
const plannerRequests = new Set();
let linkingExerciseId = null;
let linkableWorkouts = [];
let exercisePreview = null;
let dietPreview = null;
let exerciseGenerationBusy = false;
let exerciseSaveBusy = false;
let dietGenerationBusy = false;
let dietSaveBusy = false;
let dietListBusy = false;

const ALLERGY_LABELS = {
    peanuts: "Peanuts", "tree-nuts": "Tree nuts", milk: "Milk", eggs: "Eggs", fish: "Fish",
    shellfish: "Shellfish", soy: "Soy", wheat: "Wheat", gluten: "Gluten", sesame: "Sesame"
};

function optionList(values, selected = "", placeholder = "Choose one") {
    return `<option value="">${escapeHtml(placeholder)}</option>${values.map(([value, label]) =>
        `<option value="${escapeHtml(value)}"${String(selected) === String(value) ? " selected" : ""}>${escapeHtml(label)}</option>`
    ).join("")}`;
}

function setStatus(message = "", type = "") {
    const status = byId("plannerStatus");
    status.replaceChildren();
    status.className = `planner-status${type ? ` is-${type}` : ""}`;
    if (!message) {
        status.hidden = true;
        return;
    }
    status.hidden = false;
    if (Array.isArray(message)) {
        const lead = document.createElement("span");
        lead.textContent = "Please check the following:";
        const list = document.createElement("ul");
        message.forEach((item) => {
            const li = document.createElement("li");
            li.textContent = item;
            list.appendChild(li);
        });
        status.append(lead, list);
    } else status.textContent = message;
}

function fillProfileOptions() {
    byId("profileGoal").innerHTML = optionList(PLANNER_GOALS);
    byId("profileExperience").innerHTML = optionList(PLANNER_EXPERIENCE);
    byId("profileDays").innerHTML = optionList([2, 3, 4, 5, 6].map((days) => [days, `${days} days`]), "", "Choose days");
    byId("profileDuration").innerHTML = optionList(PLANNER_DURATIONS.map((minutes) => [minutes, `${minutes} minutes`]), "", "Choose duration");
    byId("equipmentChoices").innerHTML = PLANNER_EQUIPMENT.map(([id, name]) => `
        <label class="planner-chip"><input type="checkbox" name="equipment" value="${escapeHtml(id)}"><span>${escapeHtml(name)}</span></label>
    `).join("");
    const exercises = library.map(({ id, name }) => [id, name]);
    for (const select of [byId("preferredExercises"), byId("avoidedExercises")]) {
        select.innerHTML = exercises.map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
    }
}

function setSelected(select, selected = []) {
    const selectedSet = new Set(Array.isArray(selected) ? selected : []);
    [...select.options].forEach((option) => { option.selected = selectedSet.has(option.value); });
}

function profileValuesFromForm() {
    return {
        fitnessGoal: byId("profileGoal").value,
        experienceLevel: byId("profileExperience").value,
        equipment: $$('input[name="equipment"]:checked').map((input) => input.value),
        equipmentCustom: byId("profileEquipmentCustom").value.trim(),
        workoutDays: Number(byId("profileDays").value),
        durationMinutes: Number(byId("profileDuration").value),
        preferredExerciseIds: [...byId("preferredExercises").selectedOptions].map(({ value }) => value),
        avoidedExerciseIds: [...byId("avoidedExercises").selectedOptions].map(({ value }) => value),
        setting: byId("profileSetting").value
    };
}

function fillProfile(profile) {
    if (!profile) return;
    byId("profileGoal").value = profile.fitnessGoal || "";
    byId("profileExperience").value = profile.experienceLevel || "";
    byId("profileDays").value = profile.workoutDays ? String(profile.workoutDays) : "";
    byId("profileDuration").value = profile.durationMinutes ? String(profile.durationMinutes) : "";
    byId("profileSetting").value = profile.setting || "";
    byId("profileEquipmentCustom").value = profile.equipmentCustom || "";
    const equipment = new Set(profile.equipment || []);
    $$('input[name="equipment"]').forEach((input) => { input.checked = equipment.has(input.value); });
    setSelected(byId("preferredExercises"), profile.preferredExerciseIds);
    setSelected(byId("avoidedExercises"), profile.avoidedExerciseIds);
}

function sundayDate() {
    const now = new Date();
    const date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay()));
    return date.toISOString().slice(0, 10);
}

function defaultDays() {
    const preferred = byId("preferredExercises")?.selectedOptions?.[0]?.value;
    const defaultExerciseId = preferred && exerciseIds.has(preferred) ? preferred : "squat";
    const targetDays = fitnessProfile?.workoutDays || 4;
    const workoutSlots = {
        2: [1, 4],
        3: [1, 3, 5],
        4: [1, 3, 5, 6],
        5: [1, 2, 4, 5, 6],
        6: [1, 2, 3, 4, 5, 6]
    }[targetDays] || [1, 3, 5, 6];
    return WEEKDAY_NAMES.map((_, dayOfWeek) => {
        const isRestDay = !workoutSlots.includes(dayOfWeek);
        return {
            dayOfWeek,
            isRestDay,
            title: "",
            exercises: isRestDay ? [] : [{ exerciseId: defaultExerciseId, sets: 3, reps: 10, durationSeconds: null, restSeconds: 60, notes: "" }]
        };
    });
}

function exerciseOptions(selected = "") {
    return library.map(({ id, name }) => `<option value="${escapeHtml(id)}"${id === selected ? " selected" : ""}>${escapeHtml(name)}${getExerciseById(id)?.analyzerCompatible ? " · camera analysis" : " · manual"}</option>`).join("");
}

function exerciseRow(exercise = {}, sortOrder = 0) {
    return `<div class="planner-exercise-row">
        <label><span>Exercise</span><select name="exerciseId">${exerciseOptions(exercise.exerciseId || "squat")}</select></label>
        <label><span>Sets</span><input name="sets" type="number" min="1" max="20" value="${escapeHtml(exercise.sets ?? 3)}"></label>
        <label><span>Reps</span><input name="reps" type="number" min="1" max="100" value="${escapeHtml(exercise.reps ?? 10)}"></label>
        <label><span>Seconds</span><input name="durationSeconds" type="number" min="1" max="7200" value="${escapeHtml(exercise.durationSeconds ?? "")}"></label>
        <label><span>Rest sec</span><input name="restSeconds" type="number" min="0" max="600" value="${escapeHtml(exercise.restSeconds ?? 60)}"></label>
        <label><span>Instructions</span><input name="notes" maxlength="200" value="${escapeHtml(exercise.notes || "")}" placeholder="Optional"></label>
        <button class="planner-icon-button" type="button" data-action="remove-exercise" aria-label="Remove exercise">×</button>
    </div>`;
}

function weekdayEditor(day) {
    const exercises = day.isRestDay ? [] : (day.exercises?.length ? day.exercises : [{ exerciseId: "squat", sets: 3, reps: 10, restSeconds: 60 }]);
    return `<article class="planner-day-editor" data-day="${day.dayOfWeek}">
        <div class="planner-day-editor-head">
            <strong>${WEEKDAY_NAMES[day.dayOfWeek]}</strong>
            <label class="planner-rest-toggle"><input class="day-rest-toggle" type="checkbox" ${day.isRestDay ? "checked" : ""}> Rest day</label>
            <input class="planner-day-title" maxlength="40" value="${escapeHtml(day.title || "")}" placeholder="Day focus (optional)" aria-label="${WEEKDAY_NAMES[day.dayOfWeek]} title">
        </div>
        <div class="planner-day-exercises" ${day.isRestDay ? "hidden" : ""}>${day.isRestDay ? "" : exercises.map(exerciseRow).join("")}</div>
        <p class="planner-no-exercises" ${day.isRestDay ? "" : "hidden"}>Rest day · no exercises planned</p>
        <div class="planner-day-tools"><button type="button" data-action="add-exercise" ${day.isRestDay ? "hidden" : ""}>＋ Add exercise</button></div>
    </article>`;
}

function renderPlanEditor(plan = null) {
    const days = plan?.days?.length === 7 ? plan.days : defaultDays();
    const status = plan?.status || "draft";
    const dateText = plan?.startDate || sundayDate();
    byId("planDetail").innerHTML = `<div class="planner-plan-header"><div><p class="eyebrow">${plan ? "EDIT YOUR WEEK" : "BUILD A WEEK"}</p><h3>${plan ? "Edit plan" : "New weekly plan"}</h3><p>Fill in all seven weekdays. Rest days should stay empty.</p></div></div>
        <form id="planForm" class="planner-editor" data-plan-id="${escapeHtml(plan?.id || "")}">
            <div class="planner-field-grid">
                <label class="planner-field"><span>Plan name</span><input name="name" maxlength="80" required value="${escapeHtml(plan?.name || `Week of ${dateText}`)}"></label>
                <label class="planner-field"><span>Status</span><select name="status"><option value="draft"${status === "draft" ? " selected" : ""}>Draft</option><option value="active"${status === "active" ? " selected" : ""}>Active</option><option value="archived"${status === "archived" ? " selected" : ""}>Archived</option></select></label>
                <label class="planner-field"><span>Fitness goal <small>(optional)</small></span><select name="fitnessGoal">${optionList(PLANNER_GOALS, plan?.fitnessGoal || fitnessProfile?.fitnessGoal || "", "No goal selected")}</select></label>
                <label class="planner-field"><span>Experience <small>(optional)</small></span><select name="experienceLevel">${optionList(PLANNER_EXPERIENCE, plan?.experienceLevel || fitnessProfile?.experienceLevel || "", "No level selected")}</select></label>
            </div>
            <label class="planner-field"><span>Plan notes <small>(optional)</small></span><input name="notes" maxlength="400" value="${escapeHtml(plan?.notes || "")}" placeholder="What would you like to focus on this week?"></label>
            <div class="planner-days-editor">${days.map(weekdayEditor).join("")}</div>
            <div class="planner-editor-actions"><button class="planner-button planner-button-secondary" type="button" data-action="cancel-edit">Cancel</button><button class="planner-button planner-button-primary" type="submit">${plan ? "Save changes" : "Save weekly plan"} <span>→</span></button></div>
        </form>`;
}

function renderPlanDetails(plan) {
    activePlan = plan;
    const meta = [plan.startDate && `${plan.startDate} – ${plan.endDate}`, plan.fitnessGoal, plan.experienceLevel].filter(Boolean).map((value) => String(value).replaceAll("-", " "));
    const days = [...(plan.days || [])].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
    const progress = calculateCompletionProgress(plan, completionRecords);
    byId("planDetail").innerHTML = `<div class="planner-plan-header"><div><span class="planner-status-pill">${escapeHtml(plan.status)}</span><h3>${escapeHtml(plan.name)}</h3><p>${escapeHtml(meta.join(" · ") || "Weekly plan")}</p>${plan.notes ? `<p>${escapeHtml(plan.notes)}</p>` : ""}</div><div class="planner-plan-actions"><button class="planner-button planner-button-secondary" type="button" data-action="edit-plan">Edit plan</button></div></div>
        <section class="planner-progress" aria-label="Weekly exercise progress">
            <div class="planner-progress-heading"><div><span class="planner-label">WEEKLY PROGRESS</span><strong>${progress.percentage}%</strong></div><div class="planner-progress-track"><span style="width:${progress.percentage}%"></span></div></div>
            <div class="planner-progress-counts"><span><strong>${progress.total}</strong> planned</span><span><strong>${progress.completed}</strong> completed</span><span><strong>${progress.pending}</strong> pending</span></div>
            <p>Progress reflects the saved completion records for this plan.</p>
        </section>
        <div class="planner-week-grid">${days.map((day) => `<article class="planner-week-day${day.isRestDay ? " is-rest" : ""}">
            <div class="planner-week-day-top"><h4>${escapeHtml(day.dayName || WEEKDAY_NAMES[day.dayOfWeek])}</h4><span class="planner-day-type">${day.isRestDay ? "Rest" : "Workout"}</span></div>
            ${day.title ? `<p>${escapeHtml(day.title)}</p>` : ""}
            ${day.isRestDay ? "<p class=\"planner-exercise-summary\">Take time to recover.</p>" : (day.exercises || []).map((item) => {
                const exercise = getExerciseById(item.exerciseId);
                const prescription = [`${item.sets} sets`, item.reps ? `${item.reps} reps` : null, item.durationSeconds ? `${item.durationSeconds} sec` : null, `${item.restSeconds} sec rest`].filter(Boolean).join(" · ");
                const instruction = item.notes || exercise?.instructions?.[0] || exercise?.description || "";
                const completion = completionRecords.get(item.id);
                const workout = completion?.workout;
                const workoutLine = completion?.workoutId
                    ? `<p class="planner-linked-workout">Linked workout: ${escapeHtml(workout?.title || completion.workoutId)}${workout?.date ? ` · ${escapeHtml(workout.date)}` : ""}</p>` : "";
                const selector = linkingExerciseId === item.id ? `<div class="planner-link-workout"><label>Choose a saved matching workout<select data-link-workout>${linkableWorkouts.map((entry) => `<option value="${escapeHtml(entry.id)}">${escapeHtml(entry.title || entry.exercise)} · ${escapeHtml(entry.date || "saved workout")}</option>`).join("")}</select></label><button type="button" class="planner-button planner-button-primary" data-action="confirm-analyzer-link" data-exercise-id="${escapeHtml(item.id)}" ${linkableWorkouts.length ? "" : "disabled"}>Link workout</button></div>` : "";
                const completionActions = completion
                    ? `<div class="planner-completion-actions"><span class="planner-completion-badge is-complete">✓ Completed${completion.source ? ` · ${escapeHtml(completion.source)}` : ""}</span><button type="button" class="planner-small-action" data-action="undo-completion" data-exercise-id="${escapeHtml(item.id)}">Undo</button>${workoutLine}</div>`
                    : `<div class="planner-completion-actions"><span class="planner-completion-badge">Pending</span><button type="button" class="planner-small-action" data-action="manual-completion" data-exercise-id="${escapeHtml(item.id)}">Mark complete</button><button type="button" class="planner-small-action" data-action="find-analyzer-workout" data-exercise-id="${escapeHtml(item.id)}">Link saved analyzer workout</button></div>${selector}`;
                return `<div class="planner-exercise-summary"><strong>${escapeHtml(exercise?.name || item.exerciseId)}</strong><p>${escapeHtml(prescription)}</p>${instruction ? `<p class="planner-instruction">${escapeHtml(instruction)}</p>` : ""}${completionActions}</div>`;
            }).join("")}
        </article>`).join("")}</div>`;
}

function sourceLabel(source) {
    return source === "ai" ? "AI generated" : "Rules generated";
}

function renderGeneratedExercisePreview(preview, generation) {
    const container = byId("exercisePreview");
    const days = [...(preview.days || [])].sort((a, b) => a.dayOfWeek - b.dayOfWeek);
    container.innerHTML = `<div class="planner-preview-heading"><div><span class="planner-source-pill">${escapeHtml(sourceLabel(generation?.source))}</span><h4>${escapeHtml(preview.name || "Weekly exercise plan preview")}</h4><p>Review this generated week. Nothing is saved until you approve it.</p></div><span class="planner-date-pill">Week of ${escapeHtml(preview.startDate || "")}</span></div>
        ${generation?.notice ? `<p class="planner-generation-notice">${escapeHtml(generation.notice)}</p>` : ""}
        <div class="planner-generated-week">${days.map((day) => `<article class="planner-generated-day${day.isRestDay ? " is-rest" : ""}">
            <div class="planner-week-day-top"><h5>${escapeHtml(day.dayName || WEEKDAY_NAMES[day.dayOfWeek] || "Day")}</h5><span class="planner-day-type">${day.isRestDay ? "Rest" : "Workout"}</span></div>
            ${day.title ? `<p>${escapeHtml(day.title)}</p>` : ""}
            ${day.isRestDay ? "<p class=\"planner-generated-rest\">Recovery day</p>" : (day.exercises || []).map((exercise) => {
                const entry = getExerciseById(exercise.exerciseId);
                const prescription = [`${exercise.sets} sets`, exercise.reps ? `${exercise.reps} reps` : null,
                    exercise.durationSeconds ? `${exercise.durationSeconds} sec` : null,
                    `${exercise.restSeconds} sec rest`].filter(Boolean).join(" · ");
                return `<div class="planner-generated-exercise"><strong>${escapeHtml(entry?.name || exercise.exerciseId)}</strong><p>${escapeHtml(prescription)}</p>${exercise.notes ? `<p>${escapeHtml(exercise.notes)}</p>` : ""}</div>`;
            }).join("")}
        </article>`).join("")}</div>
        <div class="planner-preview-actions"><button type="button" class="planner-button planner-button-secondary" data-action="cancel-exercise-preview">Cancel Preview</button><button type="button" class="planner-button planner-button-primary" data-action="save-exercise-preview">Approve and Save</button></div>`;
    container.hidden = false;
}

function renderDietPlanCard(plan, { source = "saved", actions = false } = {}) {
    const label = source === "saved" ? "Saved plan" : sourceLabel(source);
    const meals = Array.isArray(plan.meals) ? plan.meals : [];
    const nutrition = plan.nutrition || {};
    const preferenceText = plan.dietaryPreference ? `Preference: ${String(plan.dietaryPreference).replaceAll("-", " ")}` : "";
    const allergyText = Array.isArray(plan.allergies) ? (plan.allergies.length
        ? `Allergies considered: ${plan.allergies.map((item) => ALLERGY_LABELS[item] || item).join(", ")}`
        : "No known allergies reported") : "";
    return `<div class="planner-diet-plan-content"><div class="planner-preview-heading"><div><span class="planner-source-pill">${escapeHtml(label)}</span><h4>${source === "saved" ? "Indian diet plan" : "Your Indian diet preview"}</h4><p>${escapeHtml(plan.note || "Nutrition values are estimates for the listed servings, not personal targets.")}</p>${preferenceText ? `<p class="planner-diet-meta">${escapeHtml(preferenceText)}${allergyText ? ` · ${escapeHtml(allergyText)}` : ""}</p>` : ""}</div>${plan.createdAt ? `<span class="planner-date-pill">${escapeHtml(new Date(plan.createdAt).toLocaleDateString())}</span>` : ""}</div>
        <div class="planner-diet-nutrition" aria-label="Estimated nutrition summary">
            <div><strong>${escapeHtml(nutrition.calories ?? "—")}</strong><span>Estimated kcal</span></div>
            <div><strong>${escapeHtml(nutrition.proteinG ?? "—")} g</strong><span>Estimated protein</span></div>
            <div><strong>${escapeHtml(nutrition.carbohydratesG ?? "—")} g</strong><span>Estimated carbohydrates</span></div>
            <div><strong>${escapeHtml(nutrition.fatG ?? "—")} g</strong><span>Estimated fat</span></div>
        </div>
        <div class="planner-meal-grid">${meals.map((meal) => `<article class="planner-meal-card"><h5>${escapeHtml(String(meal.mealType || "").replaceAll("-", " "))}</h5>
            ${(meal.foods || []).map((food) => `<div class="planner-food-item"><strong>${escapeHtml(food.foodName)}</strong><p>${escapeHtml(food.servingSize)}</p><small>~${escapeHtml(food.calories)} kcal · P ${escapeHtml(food.proteinG)} g · C ${escapeHtml(food.carbohydratesG)} g · F ${escapeHtml(food.fatG)} g</small></div>`).join("")}
        </article>`).join("")}</div>
        ${actions ? `<div class="planner-preview-actions"><button type="button" class="planner-button planner-button-secondary" data-action="cancel-diet-preview">Cancel Preview</button><button type="button" class="planner-button planner-button-primary" data-action="save-diet-preview">Approve and Save Diet Plan</button></div>` : ""}
    </div>`;
}

function renderSavedDietPlans(plans = [], { loading = false, error = null } = {}) {
    const container = byId("savedDietPlans");
    if (loading) {
        container.innerHTML = "<p class=\"planner-empty-list\">Loading saved diet plans…</p>";
        return;
    }
    if (error) {
        container.innerHTML = `<p class="planner-empty-list">${escapeHtml(plannerErrorMessage(error))}</p>`;
        return;
    }
    if (!plans.length) {
        container.innerHTML = "<p class=\"planner-empty-list\">No saved diet plans yet. Generate a preview and approve it to save.</p>";
        return;
    }
    container.innerHTML = plans.map((plan) => `<article class="planner-saved-diet-card">${renderDietPlanCard(plan)}</article>`).join("");
}

function selectedDietAllergies() {
    return $$('input[name="allergies"]:checked', byId("dietAllergyOptions")).map((input) => input.value);
}

function resetDietPreferenceFields() {
    byId("dietPreview").replaceChildren();
    byId("dietPreview").hidden = true;
    dietPreview = null;
}

async function handlePlannerAuthError(error) {
    if (error?.status === 403) {
        setStatus("Your account is signed in but does not have access to this planner action.", "error");
        return;
    }
    if (error?.status !== 401) return;
    try {
        const user = await refreshCurrentUser();
        if (!canAccessPlanner(user)) {
            showLoginRequired();
            return;
        }
        setStatus("Your account is signed in, but the planner rejected this request. Reload the page and try again.", "error");
    } catch {
        setStatus("We couldn't verify your sign-in. Check your connection and reload the planner.", "error");
    }
}

function renderPlanList(plans = [], { loading = false, error = null } = {}) {
    const list = byId("planList");
    const state = planListState({ plans, loading, error });
    if (state === "loading") {
        list.innerHTML = "<div class=\"planner-empty-list\">Loading your plans…</div>";
        return;
    }
    if (state === "error") {
        list.innerHTML = `<div class="planner-empty-list">${escapeHtml(plannerErrorMessage(error))}</div>`;
        return;
    }
    if (state === "empty") {
        list.innerHTML = "<div class=\"planner-empty-list\">No plans for this filter yet. Create a manual weekly plan to see it here.</div>";
        return;
    }
    list.innerHTML = plans.map((plan) => `<button type="button" class="planner-plan-item${plan.id === selectedPlanId ? " is-selected" : ""}" data-plan-id="${escapeHtml(plan.id)}">
        <span class="planner-status-pill">${escapeHtml(plan.status)}</span><strong>${escapeHtml(plan.name)}</strong><small>${escapeHtml([plan.startDate, plan.fitnessGoal?.replaceAll("-", " ")].filter(Boolean).join(" · ") || "Weekly plan")}</small>
    </button>`).join("");
}

async function loadPlans(status = "") {
    renderPlanList([], { loading: true });
    try {
        const plans = await loadWeeklyPlans(getExercisePlans, status);
        renderPlanList(plans || []);
    } catch (error) {
        renderPlanList([], { error });
        if (error?.status === 401) void handlePlannerAuthError(error);
    }
}

async function openPlan(id) {
    selectedPlanId = id;
    activePlan = null;
    completionRecords.clear();
    linkingExerciseId = null;
    linkableWorkouts = [];
    byId("planDetail").innerHTML = "<div class=\"planner-empty\"><p>Loading this week…</p></div>";
    try {
        const plan = await loadWeeklyPlan(getExercisePlan, id);
        selectedPlanId = plan.id;
        for (const [exerciseId, completion] of completionMapFromPlan(plan)) {
            completionRecords.set(exerciseId, completion);
        }
        renderPlanDetails(plan);
        await loadPlans(byId("planStatusFilter").value);
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        byId("planDetail").innerHTML = `<div class="planner-empty"><h3>Could not open this plan</h3><p>${escapeHtml(plannerErrorMessage(error))}</p></div>`;
        if (error?.status === 404) selectedPlanId = null;
        if (error?.status === 401) void handlePlannerAuthError(error);
    }
}

function formDayValues(form) {
    return $$(".planner-day-editor", form).map((dayElement) => {
        const dayOfWeek = Number(dayElement.dataset.day);
        const isRestDay = $(".day-rest-toggle", dayElement).checked;
        const exercises = isRestDay ? [] : $$(".planner-exercise-row", dayElement).map((row) => ({
            exerciseId: $("[name=exerciseId]", row).value,
            sets: $("[name=sets]", row).value,
            reps: $("[name=reps]", row).value,
            durationSeconds: $("[name=durationSeconds]", row).value,
            restSeconds: $("[name=restSeconds]", row).value,
            notes: $("[name=notes]", row).value
        }));
        return { dayOfWeek, isRestDay, title: $(".planner-day-title", dayElement).value, exercises };
    });
}

function readPlanForm(form) {
    const fields = Object.fromEntries(new FormData(form).entries());
    const { plan, errors } = buildPlanPayload(fields, formDayValues(form));
    return { plan, errors };
}

function showLoginRequired() {
    byId("plannerGate").hidden = false;
    byId("plannerApp").hidden = true;
}

async function initialize() {
    let user;
    try {
        // Recheck the HttpOnly server session before showing the sign-in gate.
        // The cached navbar profile can briefly outlive a session change in another tab.
        user = await refreshCurrentUser();
    } catch {
        byId("plannerGate").hidden = true;
        byId("plannerApp").hidden = false;
        setStatus("We couldn't verify your sign-in. Check your connection and reload the planner.", "error");
        return;
    }
    if (!canAccessPlanner(user)) {
        showLoginRequired();
        return;
    }
    byId("plannerGate").hidden = true;
    byId("plannerApp").hidden = false;
    setStatus("Loading your fitness profile…");
    try {
        fitnessProfile = await loadFitnessProfile(getFitnessProfile);
        fillProfile(fitnessProfile);
        setStatus(fitnessProfile ? "" : "Your profile is ready to set up. Save it when you are done.");
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        if (error?.status === 401) {
            await handlePlannerAuthError(error);
            return;
        }
    }
    await loadPlans();
}

async function requestExercisePreview() {
    if (exerciseGenerationBusy) return;
    if (!fitnessProfile) {
        setStatus("Save your fitness profile before generating a plan.", "error");
        byId("profileTab").click();
        return;
    }
    exerciseGenerationBusy = true;
    const button = byId("generateExerciseButton");
    button.disabled = true;
    button.textContent = "Generating preview…";
    setStatus("Generating a seven-day exercise preview…");
    try {
        const outcome = await runExclusiveAction(plannerRequests, "exercise-generate", generateExercisePlan);
        if (outcome.duplicate) {
            setStatus("Exercise plan generation is already in progress.", "error");
            return;
        }
        const result = outcome.result;
        if (!result?.preview || result.preview.days?.length !== 7 || !["ai", "rules"].includes(result.generation?.source)) {
            throw new Error("The server returned an incomplete exercise preview. Please try again.");
        }
        exercisePreview = result.preview;
        renderGeneratedExercisePreview(exercisePreview, result.generation);
        setStatus(`${sourceLabel(result.generation.source)} preview ready. Review it before saving.`);
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        handlePlannerAuthError(error);
    } finally {
        exerciseGenerationBusy = false;
        button.disabled = false;
        button.innerHTML = "Generate Exercise Plan <span>→</span>";
    }
}

async function saveExercisePreview() {
    if (!exercisePreview || exerciseSaveBusy) return;
    exerciseSaveBusy = true;
    const previewButtons = $$('button[data-action]', byId("exercisePreview"));
    previewButtons.forEach((button) => { button.disabled = true; });
    const button = $(`[data-action="save-exercise-preview"]`, byId("exercisePreview"));
    if (button) button.textContent = "Saving plan…";
    setStatus("Saving the approved exercise plan…");
    try {
        // This is a new plan POST. Existing plans and their completion history are not edited.
        const outcome = await runExclusiveAction(plannerRequests, "exercise-save", () => createExercisePlan(exercisePreview));
        if (outcome.duplicate) {
            setStatus("This exercise plan is already being saved.", "error");
            return;
        }
        const saved = outcome.result;
        if (!saved?.id) throw new Error("The server did not confirm that the exercise plan was saved.");
        exercisePreview = null;
        byId("exercisePreview").replaceChildren();
        byId("exercisePreview").hidden = true;
        selectedPlanId = saved.id;
        await loadPlans(byId("planStatusFilter").value);
        await openPlan(saved.id);
        setStatus("Your approved exercise plan was saved.", "success");
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        handlePlannerAuthError(error);
    } finally {
        exerciseSaveBusy = false;
        $$('button[data-action]', byId("exercisePreview")).forEach((button) => { button.disabled = false; });
    }
}

function cancelExercisePreview() {
    exercisePreview = null;
    byId("exercisePreview").replaceChildren();
    byId("exercisePreview").hidden = true;
    setStatus("Exercise preview cancelled. Nothing was saved.");
}

async function requestDietPreview(event) {
    event.preventDefault();
    if (dietGenerationBusy) return;
    const dietaryPreference = byId("dietPreference").value;
    const hasNoKnownAllergies = byId("noKnownAllergies").checked;
    const allergies = selectedDietAllergies();
    const draft = buildDietRequest({ dietaryPreference, allergies, noKnownAllergies: hasNoKnownAllergies });
    if (draft.errors.length) {
        setStatus(draft.errors, "error");
        if (!dietaryPreference) byId("dietPreference").focus();
        return;
    }
    dietGenerationBusy = true;
    const button = byId("generateDietButton");
    button.disabled = true;
    button.textContent = "Generating preview…";
    setStatus("Creating your Indian diet preview…");
    try {
        const outcome = await runExclusiveAction(plannerRequests, "diet-generate", () => generateDietPlan(draft.request));
        if (outcome.duplicate) {
            setStatus("Diet plan generation is already in progress.", "error");
            return;
        }
        const result = outcome.result;
        if (!result?.preview?.meals || !["ai", "rules"].includes(result.generation?.source)) {
            throw new Error("The server returned an incomplete diet preview. Please try again.");
        }
        dietPreview = result.preview;
        byId("dietPreview").innerHTML = renderDietPlanCard(dietPreview, { source: result.generation.source, actions: true });
        byId("dietPreview").hidden = false;
        setStatus(`${sourceLabel(result.generation.source)} diet preview ready. Nutrition values are estimates; review before saving.`);
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        handlePlannerAuthError(error);
    } finally {
        dietGenerationBusy = false;
        button.disabled = false;
        button.innerHTML = "Generate diet preview <span>→</span>";
    }
}

async function saveDietPreview() {
    if (!dietPreview || dietSaveBusy) return;
    dietSaveBusy = true;
    const previewButtons = $$('button[data-action]', byId("dietPreview"));
    previewButtons.forEach((button) => { button.disabled = true; });
    const button = $(`[data-action="save-diet-preview"]`, byId("dietPreview"));
    if (button) button.textContent = "Saving diet plan…";
    setStatus("Saving your approved diet plan…");
    try {
        const outcome = await runExclusiveAction(plannerRequests, "diet-save", () => saveApprovedDietPlan(dietPreview));
        if (outcome.duplicate) {
            setStatus("This diet plan is already being saved.", "error");
            return;
        }
        const saved = outcome.result;
        if (!saved?.id) throw new Error("The server did not confirm that the diet plan was saved.");
        resetDietPreferenceFields();
        await loadSavedDietPlans({ quiet: true });
        setStatus("Your approved diet plan was saved.", "success");
    } catch (error) {
        setStatus(error?.status === 409 ? `This diet plan is already in your saved history. ${error.message || "Choose View saved diet plans."}` : plannerErrorMessage(error), "error");
        handlePlannerAuthError(error);
    } finally {
        dietSaveBusy = false;
        $$('button[data-action]', byId("dietPreview")).forEach((button) => { button.disabled = false; });
    }
}

function cancelDietPreview() {
    resetDietPreferenceFields();
    setStatus("Diet preview cancelled. Nothing was saved.");
}

async function loadSavedDietPlans({ quiet = false } = {}) {
    if (dietListBusy) return;
    dietListBusy = true;
    if (!quiet) renderSavedDietPlans([], { loading: true });
    try {
        const plans = await getSavedDietPlans();
        renderSavedDietPlans(plans || []);
    } catch (error) {
        renderSavedDietPlans([], { error });
        handlePlannerAuthError(error);
        if (!quiet) setStatus(plannerErrorMessage(error), "error");
    } finally {
        dietListBusy = false;
    }
}

fillProfileOptions();

const plannerTabs = [
    [byId("profileTab"), byId("profilePanel")],
    [byId("plansTab"), byId("plansPanel")],
    [byId("dietTab"), byId("dietPanel")]
];
plannerTabs.forEach(([tab, panel]) => tab.addEventListener("click", () => {
    plannerTabs.forEach(([otherTab, otherPanel]) => {
        const selected = otherTab === tab;
        otherTab.classList.toggle("is-active", selected);
        otherTab.setAttribute("aria-selected", String(selected));
        otherPanel.hidden = !selected;
    });
}));

byId("generateExerciseButton").addEventListener("click", requestExercisePreview);
byId("exercisePreview").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "cancel-exercise-preview") cancelExercisePreview();
    if (action === "save-exercise-preview") saveExercisePreview().catch((error) => setStatus(plannerErrorMessage(error), "error"));
});
byId("dietForm").addEventListener("submit", requestDietPreview);
byId("dietPreview").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "cancel-diet-preview") cancelDietPreview();
    if (action === "save-diet-preview") saveDietPreview().catch((error) => setStatus(plannerErrorMessage(error), "error"));
});
byId("loadDietPlansButton").addEventListener("click", () => loadSavedDietPlans());
byId("noKnownAllergies").addEventListener("change", (event) => {
    if (event.target.checked) $$('input[name="allergies"]', byId("dietAllergyOptions")).forEach((input) => { input.checked = false; });
});
byId("dietAllergyOptions").addEventListener("change", (event) => {
    if (event.target.matches('input[name="allergies"]') && event.target.checked) byId("noKnownAllergies").checked = false;
});

byId("profileForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const profile = profileValuesFromForm();
    const validationErrors = validateProfileDraft(profile);
    if (validationErrors.length) {
        setStatus(validationErrors, "error");
        return;
    }
    const button = $("button[type=submit]", event.currentTarget);
    button.disabled = true;
    button.textContent = "Saving…";
    try {
        const result = await saveFitnessProfile(profile, updateFitnessProfile);
        if (result.errors.length) {
            setStatus(result.errors, "error");
            return;
        }
        const saved = result.profile;
        fitnessProfile = saved;
        fillProfile(saved);
        setStatus("Your fitness profile has been saved.", "success");
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        if (error?.status === 401) void handlePlannerAuthError(error);
    } finally {
        button.disabled = false;
        button.innerHTML = "Save fitness profile <span>→</span>";
    }
});

for (const [sourceId, otherId] of [["preferredExercises", "avoidedExercises"], ["avoidedExercises", "preferredExercises"]]) {
    byId(sourceId).addEventListener("change", () => {
        const source = byId(sourceId);
        const other = byId(otherId);
        const selected = new Set([...source.selectedOptions].map(({ value }) => value));
        let conflicts = false;
        [...other.options].forEach((option) => {
            if (selected.has(option.value) && option.selected) {
                option.selected = false;
                conflicts = true;
            }
        });
        if (conflicts) setStatus("Removed duplicate exercise from the other preference list.");
    });
}

byId("newPlanButton").addEventListener("click", () => {
    setStatus("");
    renderPlanEditor();
});

byId("planStatusFilter").addEventListener("change", () => {
    selectedPlanId = null;
    loadPlans(byId("planStatusFilter").value);
    byId("planDetail").innerHTML = "<div class=\"planner-empty\"><h3>Choose a plan to get started</h3><p>Select a saved week or create a new plan.</p></div>";
});

byId("planList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-plan-id]");
    if (button) openPlan(button.dataset.planId);
});

async function markPlannedExerciseComplete(plannedExerciseId, options) {
    const key = `${selectedPlanId}:${plannedExerciseId}`;
    const outcome = await runCompletionAction(completionRequests, key, () =>
        saveExerciseCompletion(completePlannedExercise, selectedPlanId, plannedExerciseId, options, completionRecords));
    if (outcome.duplicate) {
        setStatus("This exercise update is already in progress.", "error");
        return;
    }
    const linkedWorkout = outcome.result.workoutId
        ? linkableWorkouts.find((workout) => workout.id === outcome.result.workoutId) : null;
    completionRecords.set(plannedExerciseId, { ...outcome.result, workout: linkedWorkout || null });
    linkingExerciseId = null;
    setStatus(options.source === "analyzer" ? "Saved analyzer workout linked to this planned exercise." : "Planned exercise marked complete.", "success");
    renderPlanDetails(activePlan);
}

async function undoPlannedExercise(plannedExerciseId) {
    const key = `${selectedPlanId}:${plannedExerciseId}`;
    const outcome = await runCompletionAction(completionRequests, key, () =>
        removeExerciseCompletion(undoPlannedExerciseCompletion, selectedPlanId, plannedExerciseId, completionRecords));
    if (outcome.duplicate) {
        setStatus("This exercise update is already in progress.", "error");
        return;
    }
    if (outcome.result !== true) throw new Error("The completion was not removed. Please reload the plan and try again.");
    setStatus("Completion undone. Your workout history was kept.", "success");
    renderPlanDetails(activePlan);
}

async function showAnalyzerWorkoutChoices(plannedExerciseId) {
    const key = `workouts:${selectedPlanId}:${plannedExerciseId}`;
    setStatus("Finding saved workouts for this exercise…");
    const outcome = await runCompletionAction(completionRequests, key, async () => {
        const workouts = await getWorkouts();
        return findMatchingAnalyzerWorkouts(workouts, activePlan.days.flatMap((day) => day.exercises || []).find((exercise) => exercise.id === plannedExerciseId)?.exerciseId);
    });
    if (outcome.duplicate) return;
    linkableWorkouts = outcome.result;
    linkingExerciseId = plannedExerciseId;
    if (!linkableWorkouts.length) setStatus("No saved workout for this exact exercise was found. Save it from the Analyzer first.", "error");
    else setStatus("Choose one of your saved matching workouts to link.");
    renderPlanDetails(activePlan);
}

function showCompletionError(error) {
    setStatus(plannerErrorMessage(error), "error");
    if (activePlan) renderPlanDetails(activePlan);
    if (error?.status === 401) void handlePlannerAuthError(error);
}

byId("planDetail").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "new-plan") renderPlanEditor();
    if (action === "edit-plan" && selectedPlanId) {
        loadWeeklyPlan(getExercisePlan, selectedPlanId).then(renderPlanEditor).catch((error) => setStatus(plannerErrorMessage(error), "error"));
    }
    if (action === "cancel-edit") {
        event.preventDefault();
        if (selectedPlanId) openPlan(selectedPlanId);
        else byId("planDetail").innerHTML = "<div class=\"planner-empty\"><h3>Choose a plan to get started</h3><p>Select a saved week or create a new plan.</p></div>";
    }
    if (action === "manual-completion") {
        const id = event.target.closest("[data-exercise-id]").dataset.exerciseId;
        event.target.disabled = true;
        setStatus("Saving completion…");
        markPlannedExerciseComplete(id, { source: "manual" }).catch((error) => {
            if (error?.status === 409 && error?.code === "COMPLETION_EXISTS") {
                showCompletionError(error);
            } else showCompletionError(error);
        });
    }
    if (action === "undo-completion") {
        const id = event.target.closest("[data-exercise-id]").dataset.exerciseId;
        event.target.disabled = true;
        setStatus("Undoing completion…");
        undoPlannedExercise(id).catch(showCompletionError);
    }
    if (action === "find-analyzer-workout") {
        const id = event.target.closest("[data-exercise-id]").dataset.exerciseId;
        event.target.disabled = true;
        showAnalyzerWorkoutChoices(id).catch(showCompletionError);
    }
    if (action === "confirm-analyzer-link") {
        const id = event.target.closest("[data-exercise-id]").dataset.exerciseId;
        const workoutId = $("[data-link-workout]", byId("planDetail")).value;
        const workout = linkableWorkouts.find((item) => item.id === workoutId);
        if (!workout) {
            setStatus("Select a saved matching workout to link.", "error");
            return;
        }
        event.target.disabled = true;
        setStatus("Linking saved workout…");
        linkableWorkouts = linkableWorkouts.filter((item) => item.id !== workout.id).concat(workout);
        markPlannedExerciseComplete(id, { source: "analyzer", workoutId })
            .catch(showCompletionError);
    }
    if (action === "add-exercise") {
        const day = event.target.closest(".planner-day-editor");
        const rows = $(".planner-day-exercises", day);
        rows.insertAdjacentHTML("beforeend", exerciseRow({ exerciseId: "squat", sets: 3, reps: 10, restSeconds: 60 }, $$(".planner-exercise-row", rows).length));
    }
    if (action === "remove-exercise") {
        const row = event.target.closest(".planner-exercise-row");
        const day = event.target.closest(".planner-day-editor");
        row.remove();
        $$(".planner-exercise-row", day).forEach((exercise, index) => {
            // Order is assigned from the displayed row sequence at submit time.
            exercise.dataset.order = String(index);
        });
    }
});

byId("planDetail").addEventListener("change", (event) => {
    if (!event.target.matches(".day-rest-toggle")) return;
    const day = event.target.closest(".planner-day-editor");
    const isRest = event.target.checked;
    const exercises = $(".planner-day-exercises", day);
    exercises.hidden = isRest;
    $(".planner-no-exercises", day).hidden = !isRest;
    $("[data-action=add-exercise]", day).hidden = isRest;
    if (!isRest && !$(".planner-exercise-row", exercises)) {
        exercises.innerHTML = exerciseRow({ exerciseId: "squat", sets: 3, reps: 10, restSeconds: 60 });
    }
});

byId("planDetail").addEventListener("submit", async (event) => {
    if (event.target.id !== "planForm") return;
    event.preventDefault();
    const form = event.target;
    const { plan, errors } = readPlanForm(form);
    if (errors.length) {
        setStatus(errors, "error");
        return;
    }
    const button = $("button[type=submit]", form);
    button.disabled = true;
    button.textContent = "Saving…";
    try {
        const planId = form.dataset.planId;
        const result = await saveWeeklyPlan(plan, planId, {
            createPlan: createExercisePlan,
            updatePlan: updateExercisePlan
        });
        if (result.errors.length) {
            setStatus(result.errors, "error");
            return;
        }
        const saved = result.plan;
        selectedPlanId = saved.id;
        setStatus(planId ? "Your weekly plan was updated." : "Your weekly plan was created.", "success");
        renderPlanDetails(saved);
        await loadPlans(byId("planStatusFilter").value);
    } catch (error) {
        setStatus(plannerErrorMessage(error), "error");
        if (error?.status === 401) void handlePlannerAuthError(error);
    } finally {
        button.disabled = false;
    }
});

initialize();

// Keep an already-open planner in sync when the user signs in or out in another tab.
window.addEventListener("storage", (event) => {
    if (event.key === "ff_current_user") void initialize();
});
