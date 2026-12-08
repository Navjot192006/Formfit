# FormFit: 30-day commit roadmap

**Start date:** 8 December 2026

**Target:** one meaningful, reviewable commit per day through 6 January 2027.

The project snapshot is already published on GitHub. This plan adds a real daily development trail on top of that history; it does not rewrite or backdate published commits. Each day's commit should contain one coherent change and its relevant verification. If a planned task is already fully covered, use that day to close a real gap found during review rather than duplicating work. If a day is missed, move the remaining dates forward instead of creating an empty commit.

| Day | Date | Planned commit | Scope and completion check |
|---:|---|---|---|
| 1 | Tue, 8 Dec 2026 | `docs: add 30-day FormFit commit roadmap` | Record this schedule in the repository. |
| 2 | Wed, 9 Dec 2026 | `test: cover exercise score summary averages` | Add focused coverage for squat and curl score averages, missing values, and zero scores. |
| 3 | Thu, 10 Dec 2026 | `ui: refine responsive exercise score cards` | Review score-card wrapping and readable values at desktop, tablet, and phone widths. |
| 4 | Fri, 11 Dec 2026 | `ui: clarify reports with no completed repetitions` | Improve the no-rep result state and its next-step guidance for each supported exercise. |
| 5 | Sat, 12 Dec 2026 | `feat: show exercise-specific metrics in workout history` | Make saved squat and curl score dimensions easy to compare in History. |
| 6 | Sun, 13 Dec 2026 | `fix: align exercise names across report pages` | Check analyzer, History, Insights, and Coach Hub labels against the exercise configuration. |
| 7 | Mon, 14 Dec 2026 | `feat: export a user's workout data` | Add a user-initiated structured workout export and verify its contents and privacy boundaries. |
| 8 | Tue, 15 Dec 2026 | `fix: explain unsupported and unreadable video files` | Improve upload errors for invalid, unreadable, or unsupported media without changing analysis behavior. |
| 9 | Wed, 16 Dec 2026 | `test: cover replacing videos during analysis` | Exercise cancellation and cleanup paths when a user replaces a clip mid-analysis. |
| 10 | Thu, 17 Dec 2026 | `fix: reset video playback between analyses` | Verify seek position, object URLs, and analysis state across consecutive uploads. |
| 11 | Fri, 18 Dec 2026 | `fix: recover cleanly from camera disconnects` | Review stream shutdown and retry behavior for camera removal and device switching. |
| 12 | Sat, 19 Dec 2026 | `a11y: announce camera and tracking status changes` | Ensure camera startup, permission errors, and tracking state are understandable to assistive technology. |
| 13 | Sun, 20 Dec 2026 | `ui: explain automatic exercise suggestions` | Make the experimental classifier's suggestion and manual correction path clear without implying calibrated confidence. |
| 14 | Mon, 21 Dec 2026 | `fix: handle ambiguous automatic exercise results` | Review short, interrupted, or mixed movement sequences and preserve the manual-selection fallback. |
| 15 | Tue, 22 Dec 2026 | `test: prevent classifier evaluation data leakage` | Validate dataset labels and keep evaluation examples separate from tuning examples. |
| 16 | Wed, 23 Dec 2026 | `docs: define a privacy-safe pose labeling workflow` | Document how to label consented clips and keep raw video out of Git. |
| 17 | Thu, 24 Dec 2026 | `test: expand deadlift phase transition cases` | Cover start, lift, lockout, lowering, and incomplete-return cases using labeled pose fixtures. |
| 18 | Fri, 25 Dec 2026 | `fix: clarify deadlift camera-view limitations` | Tune the advisory from reviewed examples and keep 2D view estimates clearly approximate. |
| 19 | Sat, 26 Dec 2026 | `test: expand lunge side and return cases` | Check left/right front-leg selection, incomplete cycles, and tracking gaps. |
| 20 | Sun, 27 Dec 2026 | `fix: preserve push-up tracking gaps in rep analysis` | Check interrupted landmark sequences and avoid counting partial cycles. |
| 21 | Mon, 28 Dec 2026 | `test: cover shoulder press symmetry edge cases` | Verify both-arm measurements and partial overhead presses. |
| 22 | Tue, 29 Dec 2026 | `fix: distinguish plank pauses from valid hold time` | Review interruptions, grace gaps, alignment time, and best uninterrupted hold reporting. |
| 23 | Wed, 30 Dec 2026 | `ui: improve Coach Hub empty and error states` | Make search, loading, and request failures clear without exposing account data. |
| 24 | Thu, 31 Dec 2026 | `perf: paginate Coach Hub user accounts` | Add bounded account loading while keeping per-user workout details lazy-loaded. |
| 25 | Fri, 1 Jan 2027 | `test: cover admin profile edit conflicts` | Verify validation and duplicate-email feedback in the teacher account-management flow. |
| 26 | Sat, 2 Jan 2027 | `security: limit repeated sign-in attempts` | Add a measured server-side throttle and test its behavior without locking out normal users. |
| 27 | Sun, 3 Jan 2027 | `a11y: improve account deletion confirmation` | Make the destructive action and its data effects clear and keyboard accessible. |
| 28 | Mon, 4 Jan 2027 | `test: verify PostgreSQL queries on a disposable database` | Check PostgreSQL-specific behavior using a temporary test database; never use the live Neon database for tests. |
| 29 | Tue, 5 Jan 2027 | `docs: clarify backup and migration recovery steps` | Document safe backup, migration preconditions, and rollback expectations without running a live migration. |
| 30 | Wed, 6 Jan 2027 | `docs: publish release QA and known limitations` | Record browser/device smoke checks, tested exercises, beta limits, and remaining issues honestly. |

## Daily commit checklist

1. Work only on that day's listed scope.
2. Review the staged file list; never stage `.env`, credentials, raw videos, or unrelated local artifacts.
3. Run the relevant existing checks for the change and record any check that cannot be performed.
4. Create one commit with the planned message, then push it to `main`.
5. Keep actual Git commit dates; do not manufacture empty commits or backdate work.
