const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const HTML = fs.readFileSync(
    path.join(__dirname, "../../../static/lyria/index.html"),
    "utf8",
);
const STATS = {
    visits: 1234,
    averageListenSeconds: 200,
    days: [
        { date: "2026-12-17", visits: 5, visitors: 4 },
        { date: "2026-12-18", visits: 1, visitors: 1 },
    ],
    songs: [
        { title: "One", deleted: false, plays: 7, listenSeconds: 4000 },
        { title: "<b>Two</b>", deleted: true, plays: 1, listenSeconds: 45 },
    ],
};

async function openSection(getStats = async () => STATS) {
    const { window } = new JSDOM(HTML, { url: "https://lyria.test/lyria/" });
    const { document } = window;
    const { startListeners } = await import(
        "../../../static/lyria/listeners.js"
    );
    await startListeners(document, { getStats });
    const byId = (id) => document.getElementById(id);
    return { byId, window, text: (id) => byId(id).textContent };
}

test("shows the totals and each song's plays", async () => {
    const { byId, text } = await openSection();

    assert.equal(byId("listeners").hidden, false);
    assert.equal(byId("stats").hidden, false);
    assert.equal(text("total-visits"), "1,234");
    assert.equal(text("average-listening"), "3 min 20 sec");
    assert.deepEqual(
        [...byId("song-stats").rows].map((row) =>
            [...row.cells].map((cell) => cell.textContent),
        ),
        [
            ["One", "7", "1 hr 6 min"],
            ["<b>Two</b> (deleted)", "1", "45 sec"],
        ],
    );
});

test("draws each day, and describes the chosen one", async () => {
    const { byId, text, window } = await openSection();
    const [first, last] = byId("visitor-chart").children;

    assert.equal(first.querySelector(".bar").style.height, "100%");
    assert.equal(last.querySelector(".bar").style.height, "25%");
    assert.equal(text("day-readout"), "Dec 18: 1 visitor, 1 visit");

    first.dispatchEvent(new window.Event("pointerenter"));
    assert.equal(text("day-readout"), "Dec 17: 4 visitors, 5 visits");
    assert.equal(first.classList.contains("selected"), true);
    assert.equal(last.classList.contains("selected"), false);
});

test("marks this browser as not counted, and back", async () => {
    const { byId, text, window } = await openSection();
    const mark = () => window.localStorage.getItem("lyria-not-counted");
    assert.equal(text("toggle-counting"), "Don't count this device");

    byId("toggle-counting").click();
    assert.equal(mark(), "1");
    assert.equal(text("toggle-counting"), "Count this device again");

    byId("toggle-counting").click();
    assert.equal(mark(), null);
    assert.equal(text("toggle-counting"), "Don't count this device");
});

test("says so when the stats can't be loaded", async () => {
    const { byId, text } = await openSection(async () => {
        throw new Error("offline");
    });

    assert.match(text("stats-status"), /couldn't be loaded/);
    assert.equal(byId("stats").hidden, true);
    assert.equal(
        byId("toggle-counting").textContent,
        "Don't count this device",
    );
});
