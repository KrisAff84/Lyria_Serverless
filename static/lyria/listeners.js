// The Listeners section: visits and plays, and whether this browser is counted.

const NOT_COUNTED_KEY = "lyria-not-counted"; // Read by ../listening.js

export async function startListeners(document, api) {
    const { localStorage } = document.defaultView;
    const byId = (id) => document.getElementById(id);
    const toggle = byId("toggle-counting");
    const readout = byId("day-readout");

    function showCounting() {
        const isCounted = !localStorage.getItem(NOT_COUNTED_KEY);
        toggle.textContent = isCounted
            ? "Don't count this device"
            : "Count this device again";
        byId("counting-note").textContent = isCounted
            ? "Visits from this browser are counted."
            : "Visits from this browser aren't counted.";
    }

    function showStats({ visits, averageListenSeconds, days, songs }) {
        byId("total-visits").textContent = visits.toLocaleString("en-US");
        byId("average-listening").textContent =
            formatDuration(averageListenSeconds);
        showDays(days);
        byId("song-stats").replaceChildren(
            ...songs.map((song) =>
                element(
                    "tr",
                    {},
                    element("th", {
                        scope: "row",
                        textContent: song.deleted
                            ? `${song.title} (deleted)`
                            : song.title,
                    }),
                    element("td", {
                        textContent: song.plays.toLocaleString("en-US"),
                    }),
                    element("td", {
                        textContent: formatDuration(song.listenSeconds),
                    }),
                ),
            ),
        );
        byId("stats").hidden = false;
    }

    function showDays(days) {
        const most = Math.max(1, ...days.map(({ visitors }) => visitors));
        const bars = days.map((day) => {
            const bar = element("span", { className: "bar" });
            bar.style.height = `${(day.visitors / most) * 100}%`;
            const item = element(
                "li",
                {},
                bar,
                element("span", {
                    className: "visually-hidden",
                    textContent: describeDay(day),
                }),
            );
            // Hovering with a mouse, or tapping
            for (const type of ["pointerenter", "click"]) {
                item.addEventListener(type, () => select(item, day));
            }
            return item;
        });
        function select(item, day) {
            for (const other of bars) {
                other.classList.toggle("selected", other === item);
            }
            readout.textContent = describeDay(day);
        }

        byId("visitor-chart").replaceChildren(...bars);
        byId("chart-most").textContent = most;
        byId("chart-start").textContent = formatDate(days[0].date);
        byId("chart-end").textContent = formatDate(days.at(-1).date);
        select(bars.at(-1), days.at(-1));
    }

    function element(tag, properties, ...children) {
        const node = Object.assign(document.createElement(tag), properties);
        node.append(...children);
        return node;
    }

    toggle.addEventListener("click", () => {
        if (localStorage.getItem(NOT_COUNTED_KEY)) {
            localStorage.removeItem(NOT_COUNTED_KEY);
        } else {
            localStorage.setItem(NOT_COUNTED_KEY, "1");
        }
        showCounting();
    });

    byId("listeners").hidden = false;
    showCounting();
    const status = byId("stats-status");
    status.textContent = "Loading stats…";
    try {
        showStats(await api.getStats());
        status.textContent = "";
    } catch {
        status.textContent =
            "The stats couldn't be loaded. Reload the page to try again.";
    }
}

function describeDay({ date, visitors, visits }) {
    return `${formatDate(date)}: ${plural(visitors, "visitor")}, ${plural(visits, "visit")}`;
}

function plural(count, noun) {
    return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

function formatDate(date) {
    return new Date(`${date}T00:00`).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
    });
}

function formatDuration(seconds) {
    if (seconds < 60) return `${seconds} sec`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min ${seconds % 60} sec`;
    const hours = Math.floor(minutes / 60);
    return `${hours.toLocaleString("en-US")} hr ${minutes % 60} min`;
}
