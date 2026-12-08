
const { Client } = require("pg");

async function checkDatabase() {
    const url = process.env.DATABASE_URL;

    // Step 1: Check DATABASE_URL
    if (!url) {
        throw new Error("DATABASE_URL was not loaded from .env");
    }

    // Step 2: Display database connection details safely
    const parsedUrl = new URL(url);

    console.log("\n========== DATABASE INFORMATION ==========");
    console.log("DATABASE HOST:", parsedUrl.hostname);
    console.log("DATABASE NAME:", parsedUrl.pathname.replace("/", ""));
    console.log("===========================================\n");

    // Step 3: Create PostgreSQL connection
    const client = new Client({
        connectionString: url
    });

    try {
        // Step 4: Connect to Neon PostgreSQL
        await client.connect();

        console.log("DATABASE CONNECTION: SUCCESS");

        // Step 5: Check database and table records
        const result = await client.query(`
            SELECT
                current_database() AS database,
                current_user AS username,
                inet_server_addr()::text AS server,
                (SELECT COUNT(*) FROM users) AS users,
                (SELECT COUNT(*) FROM sessions) AS sessions,
                (SELECT COUNT(*) FROM workouts) AS workouts,
                (SELECT COUNT(*) FROM workout_reps) AS workout_reps,
                (SELECT COUNT(*) FROM video_assets) AS video_assets
        `);

        // Step 6: Display results
        console.log("\n========== DATABASE TABLE COUNTS ==========");
        console.table(result.rows);
        console.log("============================================\n");

    } catch (error) {
        console.error("DATABASE CHECK FAILED:", error.message);
        process.exitCode = 1;

    } finally {
        await client.end();
    }
}

checkDatabase().catch(error => {
    console.error("DATABASE CHECK FAILED:", error.message);
    process.exitCode = 1;
});
