const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");

const CONFIG = { domain: "login.test", clientId: "client-1" };
const SESSION_KEY = "lyria-admin-session";
const LOGIN_KEY = "lyria-admin-login";

const settle = () => new Promise((resolve) => setImmediate(resolve));

// A window with just what auth.js uses. Token requests get `responses` in turn.
function fakeWindow({
    href = "https://site.test/lyria/",
    stored = {},
    responses = [],
} = {}) {
    const storage = new Map(Object.entries(stored));
    const window = {
        crypto: globalThis.crypto,
        storage,
        requests: [],
        assigned: null,
        location: {
            href,
            origin: new URL(href).origin,
            assign: (url) => {
                window.assigned = new URL(url);
            },
        },
        history: {
            replaceState: (_state, _title, url) => {
                window.location.href = new URL(url, window.location.href).href;
            },
        },
        sessionStorage: {
            getItem: (key) => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, String(value)),
            removeItem: (key) => storage.delete(key),
        },
        fetch: async (url, { body }) => {
            window.requests.push({ url, body: Object.fromEntries(body) });
            const { ok = true, ...tokens } = responses.shift();
            return { ok, json: async () => tokens };
        },
    };
    return window;
}

async function createAuth(window) {
    const auth = await import("../../../static/lyria/auth.js");
    return { ...auth, auth: auth.createAuth(CONFIG, window) };
}

function session(expiresIn, refreshToken = "refresh-1") {
    return JSON.stringify({
        idToken: "id-1",
        refreshToken,
        expiresAt: Date.now() + expiresIn,
    });
}

test("without a session, it sends the browser to Google through Cognito", async () => {
    const window = fakeWindow();
    const { auth } = await createAuth(window);

    auth.start();
    await settle();

    const { assigned } = window;
    assert.equal(assigned.origin, "https://login.test");
    assert.equal(assigned.pathname, "/oauth2/authorize");
    const params = Object.fromEntries(assigned.searchParams);
    const login = JSON.parse(window.storage.get(LOGIN_KEY));
    const challenge = crypto
        .createHash("sha256")
        .update(login.verifier)
        .digest("base64url");
    assert.deepEqual(params, {
        response_type: "code",
        client_id: "client-1",
        redirect_uri: "https://site.test/lyria/",
        identity_provider: "Google",
        scope: "openid email",
        state: login.state,
        code_challenge: challenge,
        code_challenge_method: "S256",
    });
    assert.notEqual(login.verifier, login.state);
});

test("finishes signing in when Cognito sends the browser back", async () => {
    const window = fakeWindow({
        href: "https://site.test/lyria/?code=code-1&state=state-1",
        stored: {
            [LOGIN_KEY]: JSON.stringify({ verifier: "v-1", state: "state-1" }),
        },
        responses: [
            { id_token: "id-1", refresh_token: "refresh-1", expires_in: 3600 },
        ],
    });
    const { auth } = await createAuth(window);

    assert.equal(await auth.start(), true);

    assert.deepEqual(window.requests, [
        {
            url: "https://login.test/oauth2/token",
            body: {
                client_id: "client-1",
                grant_type: "authorization_code",
                code: "code-1",
                redirect_uri: "https://site.test/lyria/",
                code_verifier: "v-1",
            },
        },
    ]);
    assert.equal(window.location.href, "https://site.test/lyria/");
    assert.equal(window.storage.has(LOGIN_KEY), false);
    assert.equal(await auth.getToken(), "id-1");
    assert.equal(window.requests.length, 1);
});

test("refuses a code this tab didn't ask for", async () => {
    const window = fakeWindow({
        href: "https://site.test/lyria/?code=code-1&state=someone-elses",
        stored: {
            [LOGIN_KEY]: JSON.stringify({ verifier: "v-1", state: "state-1" }),
        },
    });
    const { auth, SignInError } = await createAuth(window);

    await assert.rejects(auth.start(), SignInError);
    assert.deepEqual(window.requests, []);
    assert.equal(window.location.href, "https://site.test/lyria/");
});

test("reports a sign in that Cognito refused, without trying again", async () => {
    const window = fakeWindow({
        href: "https://site.test/lyria/?error=access_denied&error_description=Not+allowed",
    });
    const { auth, SignInError } = await createAuth(window);

    await assert.rejects(auth.start(), new SignInError("Not allowed"));
    assert.equal(window.assigned, null);
});

test("uses an existing session without signing in", async () => {
    const window = fakeWindow({ stored: { [SESSION_KEY]: session(3600_000) } });
    const { auth } = await createAuth(window);

    assert.equal(await auth.start(), true);
    assert.equal(await auth.getToken(), "id-1");
    assert.equal(window.assigned, null);
});

test("renews a token that's about to expire, keeping the refresh token", async () => {
    const window = fakeWindow({
        stored: { [SESSION_KEY]: session(30_000) },
        responses: [{ id_token: "id-2", expires_in: 3600 }],
    });
    const { auth } = await createAuth(window);

    assert.equal(await auth.getToken(), "id-2");
    assert.deepEqual(window.requests[0].body, {
        client_id: "client-1",
        grant_type: "refresh_token",
        refresh_token: "refresh-1",
    });
    assert.equal(
        JSON.parse(window.storage.get(SESSION_KEY)).refreshToken,
        "refresh-1",
    );
});

test("signs in again when the token can't be renewed", async () => {
    const window = fakeWindow({
        stored: { [SESSION_KEY]: session(0) },
        responses: [{ ok: false }],
    });
    const { auth } = await createAuth(window);

    auth.getToken();
    await settle();

    assert.equal(window.assigned.pathname, "/oauth2/authorize");
    assert.equal(window.storage.has(SESSION_KEY), false);
});

test("stays signed out after signing out", async () => {
    const window = fakeWindow({ stored: { [SESSION_KEY]: session(3600_000) } });
    const { auth } = await createAuth(window);

    auth.signOut();

    assert.equal(window.assigned.pathname, "/logout");
    assert.deepEqual(Object.fromEntries(window.assigned.searchParams), {
        client_id: "client-1",
        logout_uri: "https://site.test/lyria/",
    });
    assert.equal(window.storage.has(SESSION_KEY), false);

    // Cognito sends the browser back to the page.
    window.assigned = null;
    const { auth: reloaded } = await createAuth(window);
    assert.equal(await reloaded.start(), false);
    assert.equal(window.assigned, null);
});
