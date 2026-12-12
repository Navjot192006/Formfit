# Exercise Planner completion API safety

The planner migration intentionally keeps `exercise_completions.workout_id` as a
foreign key to the existing `workouts(id)` column. It does not alter the
existing workouts table or add a workout ownership constraint there.

When the future Exercise Planner API creates a completion linked to an analyzer
workout, it must perform all checks inside the **same database transaction**
that inserts the completion:

1. Derive the owner from the authenticated session; never trust a submitted
   `user_id`.
2. Load the planned exercise through its plan and verify that the plan belongs
   to that authenticated user.
3. Load the referenced workout and verify `workouts.user_id` equals the
   authenticated user's ID.
4. Verify the workout's `exercise` ID exactly equals the planned exercise's
   `exercise_id`.
5. Insert the completion only after every check passes. Roll back the
   transaction if a check or insert fails.

For a manually marked completion without an analyzer workout, `workout_id` may
remain null. Undoing a completion deletes only its planner completion record;
it must not delete or rewrite the associated workout or repetition rows.

This is an API requirement for the later backend implementation. It is not
enforced by the current optional `workout_id` foreign key alone.
