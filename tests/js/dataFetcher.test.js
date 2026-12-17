const assert = require("node:assert/strict");
const test = require("node:test");
const { SONGS, loadPage } = require("./helpers");

test("fetchData requests the index endpoint and returns its JSON", async () => {
    const page = await loadPage();

    assert.equal(page.requests.length, 1);
    assert.match(page.requests[0], /^https:\/\/.+\/prod\/index$/);
    assert.deepEqual(await page.window.fetchData(), SONGS);
});

test("the local site uses the local API", async () => {
    const page = await loadPage(undefined, "http://localhost:8080/");

    assert.deepEqual(page.requests, ["/player-api/index"]);
});

test("the dev site uses the dev API", async () => {
    const page = await loadPage(
        undefined,
        "http://lyria-static-files-dev.s3-website-us-east-1.amazonaws.com/",
    );

    assert.deepEqual(page.requests, [
        "https://e3dwb7yi80.execute-api.us-east-1.amazonaws.com/dev/index",
    ]);
});

test("a failed response is logged and leaves the song list empty", async () => {
    const page = await loadPage(async () => ({ ok: false, status: 500 }));

    assert.equal(await page.window.fetchData(), undefined);
    assert.deepEqual(page.errors.at(1), ["Failed to fetch data"]);
    assert.equal(page.songs().length, 0);
});
