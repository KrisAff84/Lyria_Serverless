// Signs in through Cognito, which sends the browser straight on to Google.
// Uses the authorization code flow with PKCE, so the page needs no secret.
// Tokens live in sessionStorage: they last as long as the tab, and other tabs
// and sites can't read them.

const SESSION_KEY = "lyria-admin-session";
const LOGIN_KEY = "lyria-admin-login";
const SIGNED_OUT_KEY = "lyria-admin-signed-out";
const EXPIRY_MARGIN = 60_000; // Renew tokens a minute before they expire

export class SignInError extends Error {}

export function createAuth({ domain, clientId }, window) {
    const { crypto, history, location, sessionStorage: storage } = window;
    const base = `https://${domain}`;
    const redirectUri = `${location.origin}/lyria/`;
    let session = readJson(SESSION_KEY);

    function readJson(key) {
        try {
            return JSON.parse(storage.getItem(key));
        } catch {
            return null;
        }
    }

    function keepTokens(tokens) {
        session = {
            idToken: tokens.id_token,
            // Cognito only sends a refresh token on the first sign in.
            refreshToken: tokens.refresh_token ?? session?.refreshToken,
            expiresAt: Date.now() + tokens.expires_in * 1000,
        };
        storage.setItem(SESSION_KEY, JSON.stringify(session));
    }

    function forget() {
        session = null;
        storage.removeItem(SESSION_KEY);
    }

    async function requestTokens(params) {
        const response = await window.fetch(`${base}/oauth2/token`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ client_id: clientId, ...params }),
        });
        if (!response.ok) throw new SignInError("Cognito refused the sign in");
        return response.json();
    }

    // Leaves the page for Google. Never resolves, so nothing runs meanwhile.
    async function signIn() {
        storage.removeItem(SIGNED_OUT_KEY);
        const verifier = randomString(crypto);
        const state = randomString(crypto);
        storage.setItem(LOGIN_KEY, JSON.stringify({ verifier, state }));
        const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(verifier),
        );
        const params = new URLSearchParams({
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirectUri,
            identity_provider: "Google",
            scope: "openid email",
            state,
            code_challenge: base64Url(digest),
            code_challenge_method: "S256",
        });
        location.assign(`${base}/oauth2/authorize?${params}`);
        return new Promise(() => {});
    }

    return {
        // Finishes a sign in if Cognito just sent the browser back here, or
        // starts one if there's no session. Resolves to false if the user
        // signed out, and throws SignInError if signing in failed.
        async start() {
            const url = new URL(location.href);
            const code = url.searchParams.get("code");
            const error = url.searchParams.get("error");
            if (code || error) {
                const login = readJson(LOGIN_KEY);
                storage.removeItem(LOGIN_KEY);
                history.replaceState(null, "", url.pathname);
                if (error) {
                    throw new SignInError(
                        url.searchParams.get("error_description") ?? error,
                    );
                }
                // A code this tab didn't ask for could sign it in as someone else.
                if (!login || url.searchParams.get("state") !== login.state) {
                    throw new SignInError("The sign in didn't match");
                }
                keepTokens(
                    await requestTokens({
                        grant_type: "authorization_code",
                        code,
                        redirect_uri: redirectUri,
                        code_verifier: login.verifier,
                    }),
                );
            }
            if (session) return true;
            // Otherwise Google would sign them straight back in.
            if (storage.getItem(SIGNED_OUT_KEY)) return false;
            return signIn();
        },

        // A current ID token, renewed if it's about to expire. Signs in again
        // if it can't be renewed.
        async getToken() {
            if (session && session.expiresAt - EXPIRY_MARGIN > Date.now()) {
                return session.idToken;
            }
            if (session?.refreshToken) {
                try {
                    keepTokens(
                        await requestTokens({
                            grant_type: "refresh_token",
                            refresh_token: session.refreshToken,
                        }),
                    );
                    return session.idToken;
                } catch {
                    // Fall through to signing in again.
                }
            }
            forget();
            return signIn();
        },

        // For when the API refuses the token: the next getToken() signs in.
        forget,
        signIn,

        signOut() {
            forget();
            storage.setItem(SIGNED_OUT_KEY, "1");
            const params = new URLSearchParams({
                client_id: clientId,
                logout_uri: redirectUri,
            });
            location.assign(`${base}/logout?${params}`);
        },
    };
}

function randomString(crypto) {
    return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64Url(bytes) {
    const text = String.fromCharCode(...new Uint8Array(bytes));
    return btoa(text)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}
