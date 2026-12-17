const assert = require("node:assert/strict");
const test = require("node:test");

// Replaces fetch for one test, recording each request.
function stubFetch(t, status = 200) {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        requests.push({ url, ...init });
        return {
            ok: status < 300,
            status,
            json: async () => ({ version: 1, songs: [] }),
        };
    });
    return requests;
}

test("sends the ID token with each request", async (t) => {
    const requests = stubFetch(t);
    const { createApi } = await import("../../../static/lyria/api.js");
    const api = createApi("https://api.test", {
        getToken: async () => "id-1",
        forget: () => assert.fail("The token was accepted"),
    });

    await api.saveCatalog({ version: 1, songs: [] });

    assert.equal(requests[0].url, "https://api.test/catalog");
    assert.equal(requests[0].method, "PUT");
    assert.deepEqual(requests[0].headers, {
        Authorization: "Bearer id-1",
        "Content-Type": "application/json",
    });
});

test("forgets a token the API refuses", async (t) => {
    stubFetch(t, 401);
    const { createApi } = await import("../../../static/lyria/api.js");
    let forgotten = false;
    const api = createApi("https://api.test", {
        getToken: async () => "id-1",
        forget: () => {
            forgotten = true;
        },
    });

    await assert.rejects(api.getCatalog(), { status: 401 });
    assert.equal(forgotten, true);
});

test("sends no token without sign in", async (t) => {
    const requests = stubFetch(t);
    const { createApi } = await import("../../../static/lyria/api.js");

    await createApi("/admin-api").getCatalog();

    assert.deepEqual(requests[0].headers, {});
});
