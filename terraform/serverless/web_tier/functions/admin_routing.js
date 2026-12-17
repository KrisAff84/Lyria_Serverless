// CloudFront Function (cloudfront-js-2.0) for requests to /lyria*, the admin page.
// S3 only serves index.html at the site's root, so this serves it for /lyria/ too.
// /lyria redirects to /lyria/, which is where Cognito sends the browser back after
// signing in. Query strings, such as the sign-in code, are kept.

// biome-ignore lint/correctness/noUnusedVariables: CloudFront calls it by name
function handler(event) {
    var request = event.request;
    if (request.uri === "/lyria") {
        return {
            statusCode: 301,
            statusDescription: "Moved Permanently",
            headers: { location: { value: "/lyria/" } },
        };
    }
    if (request.uri === "/lyria/") {
        request.uri = "/lyria/index.html";
    }
    return request;
}
