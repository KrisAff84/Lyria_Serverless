const PROD_ENDPOINT = "https://dmhtn2p9csmfo.cloudfront.net/prod/index";

// Sites that use a different API from production
const ENDPOINTS = {
    "lyria-static-files-dev.s3-website-us-east-1.amazonaws.com":
        "https://e3dwb7yi80.execute-api.us-east-1.amazonaws.com/dev/index",
    localhost: "/player-api/index",
};

const apiEndpoint = ENDPOINTS[window.location.hostname] ?? PROD_ENDPOINT;

async function fetchData() {
    const response = await fetch(apiEndpoint);
    if (!response.ok) {
        console.error("Failed to fetch data:", response);
        return;
    }
    return response.json();
}

window.fetchData = fetchData;
