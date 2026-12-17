// Where the admin page signs in and sends its requests, for each site it runs
// on. None of this is secret. The values come from `terraform output` in
// terraform/serverless/admin_tier. `make dev` replaces this file with one for
// its fake backend.

const PROD = {
    apiUrl: "https://i5ideo5yrd.execute-api.us-east-1.amazonaws.com",
    auth: {
        domain: "meettheafflerbaughs-admin.auth.us-east-1.amazoncognito.com",
        clientId: "3g4r4c9qsnsk2ftnmabtmrra2k",
    },
};

// Dev's site is plain HTTP, which Cognito won't sign in to, so dev's admin
// page runs locally: `make dev-aws`.
const DEV = {
    apiUrl: "https://12g19965cc.execute-api.us-east-1.amazonaws.com",
    auth: {
        domain: "meettheafflerbaughs-admin-dev.auth.us-east-1.amazoncognito.com",
        clientId: "511rongjhmd4ju37mf8vjm0r76",
    },
};

const CONFIGS = {
    "meettheafflerbaughs.com": PROD,
    "www.meettheafflerbaughs.com": PROD,
    localhost: DEV,
};

export default CONFIGS[window.location.hostname] ?? null;
