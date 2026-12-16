const assert = require("node:assert/strict");
const test = require("node:test");
const { SONGS, loadPage } = require("./helpers");

test("fetchData requests the index endpoint and returns its JSON", async () => {
    const page = await loadPage();

    assert.equal(page.requests.length, 1);
    assert.match(page.requests[0], /^https:\/\/.+\/index$/);
    assert.deepEqual(await page.window.fetchData(), SONGS);
});

test("a failed response is logged and leaves the song list empty", async () => {
    const page = await loadPage(async () => ({ ok: false, status: 500 }));

    assert.equal(await page.window.fetchData(), undefined);
    assert.deepEqual(page.errors.at(1), ["Failed to fetch data"]);
    assert.equal(page.songs().length, 0);
});
