export function canAccessPlanner(user) {
    return typeof user?.id === "string" && user.id.length > 0
        && user.role !== "guest" && !user.guestId;
}

export function plannerEntryHref(user) {
    return canAccessPlanner(user) ? "planner.html" : "login.html?next=planner.html";
}

export function postLoginDestination(role, requestedNext) {
    if (typeof requestedNext === "string" && /^[\w-]+\.html$/.test(requestedNext)) return requestedNext;
    return role === "teacher" ? "coach-hub.html" : "history.html";
}
