const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const STATIC_DIR = path.join(__dirname, "..", "..", "static");
const readStatic = (file) =>
    fs.readFileSync(path.join(STATIC_DIR, file), "utf8");

const SONGS = {
    song_ids: ["id-1", "id-2", "id-3"],
    song_list: ["One", "Two", "Three"],
    audio_urls: ["one", "two", "three"].map((n) => `https://cdn.test/${n}.mp3`),
    image_urls: ["one", "two", "three"].map((n) => `https://cdn.test/${n}.png`),
    current_title: "One",
    current_audio_url: "https://cdn.test/one.mp3",
    current_image_url: "https://cdn.test/one.png",
};

// Loads the real index.html and scripts the way a browser would, with a stubbed
// network and audio element (jsdom implements neither).
async function loadPage(
    respond = async () => ({ ok: true, json: async () => SONGS }),
    url = "https://lyria.test/",
    { listening = true, prepare = () => {} } = {},
) {
    const dom = new JSDOM(readStatic("index.html"), {
        runScripts: "outside-only",
        url,
    });
    const { window } = dom;
    const { document } = window;
    await new Promise((resolve) => window.addEventListener("load", resolve));

    const requests = [];
    window.fetch = (url) => {
        requests.push(url);
        return respond();
    };
    const errors = [];
    window.console.error = (...args) => errors.push(args);

    const audio = document.getElementById("audio-player");
    let paused = true;
    Object.defineProperty(audio, "paused", { get: () => paused });
    audio.play = async () => {
        paused = false;
        audio.dispatchEvent(new window.Event("playing"));
    };
    audio.pause = () => {
        paused = true;
        audio.dispatchEvent(new window.Event("pause"));
    };

    const beacons = [];
    window.navigator.sendBeacon = (url, body) => {
        beacons.push({ url, ...JSON.parse(body) });
        return true;
    };
    prepare(window);

    window.eval(readStatic("dataFetcher.js"));
    if (listening) window.eval(readStatic("listening.js"));
    window.eval(readStatic("scripts.js"));
    document.dispatchEvent(new window.Event("DOMContentLoaded"));
    await settle();

    const byId = (id) => document.getElementById(id);
    return {
        audio,
        beacons,
        errors,
        requests,
        window,
        songs: () => [...document.querySelectorAll("#song-list li")],
        activeSongs: () =>
            [...document.querySelectorAll(".song-list-active")].map(
                (li) => li.textContent,
            ),
        title: () => byId("dynamic-title").textContent.trim(),
        image: () => byId("song-image").src,
        visibleIcon: () =>
            ["play-icon", "pause-icon"].filter(
                (id) => byId(id).style.display !== "none",
            ),
        click: async (target) => {
            const element = typeof target === "string" ? byId(target) : target;
            element.dispatchEvent(new window.Event("click", { bubbles: true }));
            await settle();
        },
        emit: async (name) => {
            audio.dispatchEvent(new window.Event(name));
            await settle();
        },
    };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

module.exports = { SONGS, loadPage };
