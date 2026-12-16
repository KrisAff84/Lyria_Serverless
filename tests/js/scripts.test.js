const assert = require("node:assert/strict");
const test = require("node:test");
const { SONGS, loadPage } = require("./helpers");

function assertShowing(page, index) {
    assert.equal(page.title(), SONGS.song_list[index]);
    assert.equal(page.audio.src, SONGS.audio_urls[index]);
    assert.equal(page.image(), SONGS.image_urls[index]);
}

test("shows the first song and lists every title on load", async () => {
    const page = await loadPage();

    assertShowing(page, 0);
    assert.deepEqual(
        page.songs().map((li) => li.textContent),
        SONGS.song_list,
    );
    assert.deepEqual(page.activeSongs(), ["One"]);
    assert.equal(page.audio.paused, true);
});

test("clicking a song selects and plays it", async () => {
    const page = await loadPage();

    await page.click(page.songs()[2]);

    assertShowing(page, 2);
    assert.deepEqual(page.activeSongs(), ["Three"]);
    assert.equal(page.audio.paused, false);
});

test("play/pause toggles playback and the visible icon", async () => {
    const page = await loadPage();
    assert.deepEqual(page.visibleIcon(), ["play-icon"]);

    await page.click("play-pause");
    assert.equal(page.audio.paused, false);
    assert.deepEqual(page.visibleIcon(), ["pause-icon"]);

    await page.click("play-pause");
    assert.equal(page.audio.paused, true);
    assert.deepEqual(page.visibleIcon(), ["play-icon"]);
});

test("skip forward advances and wraps to the first song", async () => {
    const page = await loadPage();

    await page.click("skip-forward");
    assertShowing(page, 1);
    assert.deepEqual(page.activeSongs(), ["Two"]);

    await page.click("skip-forward");
    await page.click("skip-forward");
    assertShowing(page, 0);
    assert.deepEqual(page.activeSongs(), ["One"]);
});

test("skip backward wraps to the last song", async () => {
    const page = await loadPage();

    await page.click("skip-backward");

    assertShowing(page, 2);
    assert.deepEqual(page.activeSongs(), ["Three"]);
});

test("skipping continues from a song picked in the list", async () => {
    const page = await loadPage();

    await page.click(page.songs()[1]);
    await page.click("skip-forward");

    assertShowing(page, 2);
});

test("a skipped-to song starts once, when it can play", async () => {
    const page = await loadPage();

    await page.click("skip-forward");
    assert.equal(page.audio.paused, true);

    await page.emit("canplay");
    assert.equal(page.audio.paused, false);
    assert.deepEqual(page.visibleIcon(), ["pause-icon"]);

    page.audio.pause();
    await page.emit("canplay");
    assert.equal(page.audio.paused, true);
});

test("the next song loads and is highlighted when one ends", async () => {
    const page = await loadPage();

    await page.emit("ended");

    assertShowing(page, 1);
    assert.deepEqual(page.activeSongs(), ["Two"]);
});
