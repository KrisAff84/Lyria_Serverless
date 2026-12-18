// Local development server. Serves the static site and stands in for AWS: the
// player and admin APIs, S3 uploads and the song catalog all live in memory, so
// restarting it resets everything. It has no login and must never be deployed.
//
// With ADMIN_BACKEND=aws, the admin page uses its real config instead, which on
// localhost means signing in to dev's Cognito and using dev's admin API.

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const STATIC_DIR = path.join(__dirname, "..", "static");
const CONTENT_TYPES = {
    ".css": "text/css",
    ".html": "text/html",
    ".ico": "image/x-icon",
    ".js": "text/javascript",
    ".png": "image/png",
    ".svg": "image/svg+xml",
};
const UPLOAD_RULES = {
    audio: { types: ["audio/mpeg", "audio/mp3"], maxSize: 50 * 1024 * 1024 },
    image: {
        types: ["image/jpeg", "image/png", "image/webp"],
        maxSize: 10 * 1024 * 1024,
    },
};
const SAMPLE_TITLES = [
    "Silent Night",
    "Have Yourself A Merry Little Christmas",
    "God Rest Ye Merry Gentlemen",
    "Away In A Manger",
    "O Little Town Of Bethlehem",
    "When We're Together",
    "The First Noel",
    "Believe",
    "The JD Quartet - Side 1",
    "The JD Quartet - Side 2",
];

class HttpError extends Error {
    constructor(status) {
        super(http.STATUS_CODES[status]);
        this.status = status;
    }
}

// Points the admin page at the fake API below, with no sign in.
const FAKE_ADMIN_CONFIG =
    'export default { apiUrl: "/admin-api", auth: null };\n';

function createServer({ fakeAdmin = true } = {}) {
    const media = new Map(); // id -> { type, body }
    const uploads = new Map(); // uploadId -> { kind, contentType, size, mediaId? }
    let catalog = { version: 1, songs: SAMPLE_TITLES.map(sampleSong) };

    const stats = sampleStats(catalog.songs);

    // Like src/activity.py, but a visitor counts again after a restart
    function recordActivity({ type, visitorId, songId, seconds }) {
        const today = stats.days.at(-1);
        const song = stats.songs.get(songId);
        if (type === "visit") {
            today.visits++;
            stats.visitorsToday.add(visitorId);
        } else if (type === "play" && song) {
            song.plays++;
        } else if (type === "listen" && song && seconds > 0) {
            song.listenSeconds += seconds;
        } else {
            throw new HttpError(400);
        }
    }

    // The same response as GET /stats in src/admin.py
    function listenerStats() {
        const visits = stats.days.reduce((sum, day) => sum + day.visits, 0);
        const none = { plays: 0, listenSeconds: 0 };
        const songs = catalog.songs.map(({ id, title }) => ({
            id,
            title,
            deleted: false,
            ...(stats.songs.get(id) ?? none),
        }));
        const listened = songs.reduce((sum, s) => sum + s.listenSeconds, 0);
        return {
            visits,
            averageListenSeconds: visits ? Math.round(listened / visits) : 0,
            days: stats.days.with(-1, {
                ...stats.days.at(-1),
                visitors: stats.visitorsToday.size,
            }),
            songs: songs.sort((a, b) => b.plays - a.plays),
        };
    }

    function addMedia(type, body) {
        const id = crypto.randomUUID();
        media.set(id, { type, body });
        return id;
    }

    function sampleSong(title, index) {
        return {
            id: crypto.randomUUID(),
            title,
            audioUrl: `/media/${addMedia("audio/wav", sampleTone(index))}`,
            imageUrl: `/media/${addMedia("image/svg+xml", sampleImage(index))}`,
        };
    }

    function startUpload({ kind, contentType, size }) {
        const rules = Object.hasOwn(UPLOAD_RULES, kind) && UPLOAD_RULES[kind];
        if (!rules?.types.includes(contentType)) throw new HttpError(400);
        if (!(size > 0 && size <= rules.maxSize)) throw new HttpError(400);
        const uploadId = crypto.randomUUID();
        uploads.set(uploadId, { kind, contentType, size });
        return { uploadId, url: `/fake-s3/${uploadId}` };
    }

    function receiveFile(uploadId, contentType, body) {
        const upload = uploads.get(uploadId);
        if (
            !upload ||
            upload.contentType !== contentType ||
            upload.size !== body.length
        ) {
            throw new HttpError(403);
        }
        upload.mediaId = addMedia(contentType, body);
    }

    function saveCatalog({ version, songs }) {
        if (version !== catalog.version) throw new HttpError(409);
        if (!Array.isArray(songs) || songs.length === 0) {
            throw new HttpError(400);
        }
        const fileUrl = (uploadId, kind, existing) => {
            if (!uploadId) return existing;
            const upload = uploads.get(uploadId);
            if (upload?.kind !== kind || !upload.mediaId) {
                throw new HttpError(400);
            }
            return `/media/${upload.mediaId}`;
        };
        const saved = songs.map((song) => {
            const existing = catalog.songs.find(({ id }) => id === song.id);
            const result = {
                id: existing?.id ?? crypto.randomUUID(),
                title: song.title?.trim(),
                audioUrl: fileUrl(
                    song.audioUploadId,
                    "audio",
                    existing?.audioUrl,
                ),
                imageUrl: fileUrl(
                    song.imageUploadId,
                    "image",
                    existing?.imageUrl,
                ),
            };
            const unknown = song.id && !existing;
            if (unknown || !Object.values(result).every(Boolean)) {
                throw new HttpError(400);
            }
            return result;
        });
        if (new Set(saved.map(({ id }) => id)).size !== saved.length) {
            throw new HttpError(400);
        }
        catalog = { version: version + 1, songs: saved };
        return catalog;
    }

    // The same response as src/player.py
    function playerSongs() {
        const [first] = catalog.songs;
        return {
            song_ids: catalog.songs.map((song) => song.id),
            song_list: catalog.songs.map((song) => song.title),
            audio_urls: catalog.songs.map((song) => song.audioUrl),
            image_urls: catalog.songs.map((song) => song.imageUrl),
            current_title: first.title,
            current_audio_url: first.audioUrl,
            current_image_url: first.imageUrl,
        };
    }

    async function handle(request, response) {
        const { pathname } = new URL(request.url, "http://localhost");
        const route = `${request.method} ${pathname}`;
        const id = pathname.split("/")[2];

        if (fakeAdmin && route === "GET /lyria/config.js") {
            response.writeHead(200, {
                "Cache-Control": "no-store",
                "Content-Type": "text/javascript",
            });
            return response.end(FAKE_ADMIN_CONFIG);
        }
        if (route === "GET /player-api/index") {
            return sendJson(response, playerSongs());
        }
        if (route === "POST /player-api/activity") {
            recordActivity(await readJson(request));
            return response.writeHead(204).end();
        }
        if (route === "GET /admin-api/stats") {
            return sendJson(response, listenerStats());
        }
        if (route === "GET /admin-api/catalog") {
            return sendJson(response, catalog);
        }
        if (route === "PUT /admin-api/catalog") {
            return sendJson(response, saveCatalog(await readJson(request)));
        }
        if (route === "POST /admin-api/uploads") {
            return sendJson(response, startUpload(await readJson(request)));
        }
        if (route.startsWith("PUT /fake-s3/")) {
            const type = request.headers["content-type"];
            receiveFile(id, type, await readBody(request));
            return response.writeHead(200).end();
        }
        if (route.startsWith("GET /media/")) {
            const file = media.get(id);
            if (!file) throw new HttpError(404);
            return sendMedia(request, response, file);
        }
        if (request.method === "GET") {
            return sendStatic(response, pathname);
        }
        throw new HttpError(404);
    }

    return http.createServer((request, response) => {
        handle(request, response).catch((error) => {
            if (!error.status) console.error(error);
            response.writeHead(error.status ?? 500).end(error.message);
        });
    });
}

async function readBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return Buffer.concat(chunks);
}

async function readJson(request) {
    try {
        return JSON.parse(await readBody(request));
    } catch {
        throw new HttpError(400);
    }
}

function sendJson(response, data) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(data));
}

// Safari only plays audio from servers that support range requests.
function sendMedia(request, response, { type, body }) {
    const headers = { "Accept-Ranges": "bytes", "Content-Type": type };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    if (!range) return response.writeHead(200, headers).end(body);

    const start = Number(range[1]);
    const last = body.length - 1;
    const end = range[2] ? Math.min(Number(range[2]), last) : last;
    if (start > end) throw new HttpError(416);
    headers["Content-Range"] = `bytes ${start}-${end}/${body.length}`;
    response.writeHead(206, headers).end(body.subarray(start, end + 1));
}

function sendStatic(response, pathname) {
    // "/lyria" -> "/lyria/index.html", as the CloudFront function will do.
    const page = path.extname(pathname)
        ? pathname
        : path.posix.join(pathname, "index.html");
    const file = path.join(STATIC_DIR, page);
    const type = CONTENT_TYPES[path.extname(file)];
    if (!file.startsWith(STATIC_DIR + path.sep) || !type) {
        throw new HttpError(404);
    }
    let body;
    try {
        body = fs.readFileSync(file);
    } catch {
        throw new HttpError(404);
    }
    response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": type,
    });
    response.end(body);
}

// Made-up activity for the 29 days before today.
function sampleStats(songs) {
    const days = Array.from({ length: 30 }, (_, index) => {
        const date = new Date();
        date.setDate(date.getDate() - (29 - index));
        const visitors = index === 29 ? 0 : (index * 7) % 11;
        return {
            date: date.toLocaleDateString("sv-SE"), // YYYY-MM-DD
            visits: visitors + Math.floor(visitors / 3),
            visitors,
        };
    });
    const totals = songs.map(({ id }, index) => {
        const plays = 60 - index * 6;
        return [id, { plays, listenSeconds: plays * 170 }];
    });
    return { days, songs: new Map(totals), visitorsToday: new Set() };
}

function sampleImage(index) {
    return Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${index * 55} 45% 45%)"/><text x="150" y="190" font-family="Arial" font-size="120" fill="#fff" text-anchor="middle">${index + 1}</text></svg>`,
    );
}

// 40 seconds of a quiet tone, long enough to count as a play, with a different pitch for each song.
function sampleTone(index) {
    const rate = 8000;
    const samples = rate * 40;
    const wav = Buffer.alloc(44 + samples);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + samples, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); // PCM
    wav.writeUInt16LE(1, 22); // Mono
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate, 28);
    wav.writeUInt16LE(1, 32);
    wav.writeUInt16LE(8, 34); // Bits per sample
    wav.write("data", 36);
    wav.writeUInt32LE(samples, 40);
    const pitch = 262 * 2 ** ((index * 2) / 12);
    for (let i = 0; i < samples; i++) {
        const wave = Math.sin((2 * Math.PI * pitch * i) / rate);
        wav[44 + i] = 128 + Math.round(wave * 25);
    }
    return wav;
}

if (require.main === module) {
    const port = Number(process.env.PORT ?? 8080);
    const fakeAdmin = process.env.ADMIN_BACKEND !== "aws";
    createServer({ fakeAdmin }).listen(port, "127.0.0.1", () => {
        console.log(`Player: http://localhost:${port}/`);
        console.log(`Admin:  http://localhost:${port}/lyria/`);
        if (!fakeAdmin) console.log("The admin page uses dev's real backend.");
    });
}

module.exports = { createServer };
