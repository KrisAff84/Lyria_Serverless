const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// CloudFront runs the file as a script that defines `handler`.
const context = {};
vm.runInNewContext(
    fs.readFileSync(
        path.join(
            __dirname,
            "../../terraform/serverless/web_tier/functions/admin_routing.js",
        ),
        "utf8",
    ),
    context,
);

const route = (uri, querystring = {}) =>
    context.handler({ request: { uri, querystring, headers: {} } });

test("/lyria redirects to /lyria/", () => {
    // A plain copy, as objects from the vm context have its prototypes.
    assert.deepEqual(JSON.parse(JSON.stringify(route("/lyria"))), {
        statusCode: 301,
        statusDescription: "Moved Permanently",
        headers: { location: { value: "/lyria/" } },
    });
});

test("/lyria/ serves the admin page, keeping the sign-in code", () => {
    const querystring = { code: { value: "abc" }, state: { value: "xyz" } };

    const request = route("/lyria/", querystring);

    assert.equal(request.uri, "/lyria/index.html");
    assert.equal(request.querystring, querystring);
});

test("the admin page's files are left alone", () => {
    for (const uri of ["/lyria/main.js", "/lyria/styles.css", "/lyria-other"]) {
        assert.equal(route(uri).uri, uri);
    }
});
