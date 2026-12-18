// Counts visits and listening, for the stats on the admin page (src/activity.py).
// Visitors are only known by a random id that their browser makes up. Browsers
// marked with "Don't count this device" on the admin page send nothing.
// The player works without this file, in case something blocks it.
(() => {
    // The values come from `terraform output` in
    // terraform/serverless/application_tier. Other sites aren't counted.
    const PROD =
        "https://187hradani.execute-api.us-east-1.amazonaws.com/prod/activity";
    const ACTIVITY_URLS = {
        "meettheafflerbaughs.com": PROD,
        "www.meettheafflerbaughs.com": PROD,
        "lyria-static-files-dev.s3-website-us-east-1.amazonaws.com":
            "https://e3dwb7yi80.execute-api.us-east-1.amazonaws.com/dev/activity",
        localhost: "/player-api/activity",
    };
    const VISITOR_KEY = "lyria-visitor";
    const NOT_COUNTED_KEY = "lyria-not-counted"; // Set by lyria/listeners.js
    const PLAY_AFTER = 30_000; // Milliseconds of listening that count as a play

    const url = ACTIVITY_URLS[window.location.hostname];

    // Checked each time, so that it also applies to pages that are already open.
    const isCounted = () => url && !readStorage(NOT_COUNTED_KEY);

    function send(activity) {
        if (!isCounted()) return;
        // Unlike fetch, this still arrives if the page is closing.
        navigator.sendBeacon(url, JSON.stringify(activity));
    }

    function readStorage(key) {
        try {
            return localStorage.getItem(key);
        } catch {
            return null; // The browser blocks storage
        }
    }

    function getVisitorId() {
        const saved = readStorage(VISITOR_KEY);
        if (saved) return saved;
        // Not crypto.randomUUID(), which dev's plain HTTP site can't use.
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        const id = Array.from(bytes, (byte) =>
            byte.toString(16).padStart(2, "0"),
        ).join("");
        try {
            localStorage.setItem(VISITOR_KEY, id);
        } catch {
            // Each visit counts as a new visitor.
        }
        return id;
    }

    window.trackListening = (audio, getSongId) => {
        let songId; // Captured on play, as the player moves on before it's reported
        let listened; // Milliseconds
        let reported; // Seconds
        let isPlayCounted;
        let last = null; // When and where playback last was, or null if paused

        function startSong() {
            songId = null;
            listened = 0;
            reported = 0;
            isPlayCounted = false;
            last = null;
        }

        function count() {
            if (!last) return;
            const now = {
                time: performance.now(),
                position: audio.currentTime,
            };
            // The smaller of the two, so that skipping ahead, buffering and a
            // sleeping computer don't count as listening.
            const passed = now.time - last.time;
            const moved = (now.position - last.position) * 1000;
            listened += Math.max(0, Math.min(passed, moved));
            last = now;
            if (songId && !isPlayCounted && listened >= PLAY_AFTER) {
                isPlayCounted = true;
                send({ type: "play", songId });
            }
        }

        // Sends only what's new, so it can run any number of times.
        function report() {
            count();
            const seconds = Math.floor(listened / 1000) - reported;
            if (!songId || seconds <= 0) return;
            reported += seconds;
            send({ type: "listen", songId, seconds });
        }

        startSong();
        audio.addEventListener("playing", () => {
            count();
            songId ??= getSongId();
            last = { time: performance.now(), position: audio.currentTime };
        });
        audio.addEventListener("timeupdate", count);
        audio.addEventListener("pause", () => {
            report();
            last = null;
        });
        // The song changed
        audio.addEventListener("emptied", () => {
            report();
            startSong();
        });
        // Phones often close a page without saying so, but they do say when
        // it's hidden. Music can carry on after that.
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") report();
        });
        window.addEventListener("pagehide", report);
    };

    if (isCounted()) send({ type: "visit", visitorId: getVisitorId() });
})();
