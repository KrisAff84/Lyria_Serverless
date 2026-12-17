import { createApi } from "./api.js";
import { startApp } from "./app.js";
import { createAuth, SignInError } from "./auth.js";
import config from "./config.js";

const byId = (id) => document.getElementById(id);

function showSignedOut(message) {
    byId("status").textContent = message;
    byId("sign-in").hidden = false;
}

async function main() {
    if (!config) {
        byId("status").textContent =
            "The admin page isn't available on this site.";
        return;
    }

    const auth = config.auth ? createAuth(config.auth, window) : null;
    if (auth) {
        byId("sign-in").addEventListener("click", () => auth.signIn());
        byId("sign-out").addEventListener("click", () => auth.signOut());
        try {
            if (!(await auth.start())) {
                showSignedOut("You're signed out.");
                return;
            }
        } catch (error) {
            if (!(error instanceof SignInError)) throw error;
            showSignedOut(`Signing in failed: ${error.message}`);
            return;
        }
        byId("sign-out").hidden = false;
    }

    await startApp(document, createApi(config.apiUrl, auth));
}

main();
