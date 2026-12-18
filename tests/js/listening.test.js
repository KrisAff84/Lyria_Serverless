const assert = require("node:assert/strict");
const test = require("node:test");
const { loadPage } = require("./helpers");

const SITE = "https://meettheafflerbaughs.com/";

// Opens the player with a clock that only moves when told to.
async function openPlayer({ url = SITE, notCounted = false, visitor } = {}) {
    let time = 0;
    let position = 0;
    const page = await loadPage(undefined, url, {
        prepare({ document, localStorage, performance }) {
            performance.now = () => time;
            Object.defineProperty(
                document.getElementById("audio-player"),
                "currentTime",
                { get: () => position },
            );
            if (notCounted) localStorage.setItem("lyria-not-counted", "1");
            if (visitor) localStorage.setItem("lyria-visitor", visitor);
        },
    });
    return {
        ...page,
        // Time passes, and playback moves on by as much unless `moved` says otherwise.
        async pass(seconds, moved = seconds) {
            time += seconds * 1000;
            position += moved;
            await page.emit("timeupdate");
        },
        // What browsers do after audio.src changes
        async loadSong() {
            position = 0;
            await page.emit("emptied");
            await page.emit("playing");
        },
        async hide() {
            const { document, Event } = page.window;
            Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value: "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
            page.window.dispatchEvent(new Event("pagehide"));
        },
        sent: () =>
            page.beacons
                .filter(({ type }) => type !== "visit")
                .map(({ type, songId, seconds }) =>
                    [type, songId, seconds].filter(Boolean).join(" "),
                ),
    };
}

test("a visit sends a random id that the browser keeps", async () => {
    const { beacons, window } = await openPlayer();

    assert.equal(beacons.length, 1);
    assert.equal(beacons[0].type, "visit");
    assert.match(beacons[0].url, /\/prod\/activity$/);
    assert.match(beacons[0].visitorId, /^[0-9a-f]{32}$/);
    assert.equal(
        window.localStorage.getItem("lyria-visitor"),
        beacons[0].visitorId,
    );

    const visitor = "c".repeat(32);
    const again = await openPlayer({ visitor });
    assert.equal(again.beacons[0].visitorId, visitor);
});

test("a play counts once, after 30 seconds", async () => {
    const page = await openPlayer();
    await page.click("play-pause");

    await page.pass(29);
    assert.deepEqual(page.sent(), []);
    await page.pass(1);
    await page.pass(60);
    assert.deepEqual(page.sent(), ["play id-1"]);
});

test("changing the song reports the old one and starts again", async () => {
    const page = await openPlayer();
    await page.click("play-pause");
    await page.pass(31);

    await page.click("skip-forward");
    await page.loadSong();
    await page.pass(10);
    await page.hide();

    assert.deepEqual(page.sent(), [
        "play id-1",
        "listen id-1 31",
        "listen id-2 10",
    ]);
});

test("only reports what's new, so nothing is counted twice", async () => {
    const page = await openPlayer();
    await page.click("play-pause");
    await page.pass(10);
    await page.hide();
    await page.pass(5);
    await page.click("play-pause");
    await page.hide();

    assert.deepEqual(page.sent(), ["listen id-1 10", "listen id-1 5"]);
});

test("pauses, skipping ahead and a sleeping computer aren't listening", async () => {
    const page = await openPlayer();
    await page.click("play-pause");
    await page.pass(5);
    await page.click("play-pause");
    await page.pass(100, 0);
    await page.click("play-pause");
    await page.pass(1, 60);
    await page.pass(3600, 1);
    await page.hide();

    assert.deepEqual(page.sent(), ["listen id-1 5", "listen id-1 2"]);
});

test("a browser marked as not counted sends nothing", async () => {
    const page = await openPlayer({ notCounted: true });
    await page.click("play-pause");
    await page.pass(40);
    await page.hide();

    assert.deepEqual(page.beacons, []);
    assert.equal(page.window.localStorage.getItem("lyria-visitor"), null);
});

test("other sites aren't counted", async () => {
    const page = await openPlayer({ url: "https://lyria.test/" });

    assert.deepEqual(page.beacons, []);
});

test("the player works if listening.js is blocked", async () => {
    const page = await loadPage(undefined, SITE, { listening: false });
    await page.click("play-pause");

    assert.equal(page.audio.paused, false);
    assert.deepEqual(page.errors, []);
});
