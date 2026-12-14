"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function configuredApiBase(hostname) {
    const context = { location: { hostname } };
    vm.runInNewContext(fs.readFileSync(path.join(root, "api-config.js"), "utf8"), context);
    return context.FORMFIT_API_BASE_URL;
}

test("Vercel pages use the same-origin API while local development keeps its existing API selection", () => {
    assert.equal(configuredApiBase("formfit-kappa.vercel.app"), "/api");
    assert.equal(configuredApiBase("formfit-kappa-git-fix.vercel.app"), "/api");
    assert.equal(configuredApiBase("localhost"), "");
    assert.equal(configuredApiBase("127.0.0.1"), "");
    assert.equal(configuredApiBase("formfit-mp8d.onrender.com"), "");
});

test("Vercel proxies API paths to the existing Render API without changing the browser origin", () => {
    const config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
    assert.deepEqual(config.rewrites, [{
        source: "/api/:path*",
        destination: "https://formfit-mp8d.onrender.com/api/:path*"
    }]);

    const profilePath = "/api/planner/profile";
    const expectedUpstream = "https://formfit-mp8d.onrender.com/api/planner/profile";
    assert.equal(
        config.rewrites[0].destination.replace(":path*", profilePath.slice("/api/".length)),
        expectedUpstream
    );
});
