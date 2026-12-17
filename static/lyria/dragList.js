// Reorders the rows of a list by dragging their `.handle` with a mouse, pen or
// finger. HTML drag and drop isn't used because it doesn't work on most phones.

const SCROLL_EDGE = 60;
const SCROLL_STEP = 8;

export function makeDraggable(list, onMove) {
    const window = list.ownerDocument.defaultView;

    list.addEventListener("pointerdown", (event) => {
        const handle = event.target.closest(".handle");
        if (!handle || event.button !== 0 || !event.isPrimary) return;

        const row = handle.closest("li");
        const originalOrder = [...list.children];
        let y = event.clientY;
        let frame = window.requestAnimationFrame(step);
        handle.setPointerCapture(event.pointerId);
        row.classList.add("dragging");

        // The dragged row itself is never moved in the DOM, only its neighbours,
        // because moving it would end the pointer capture.
        function step() {
            if (y < SCROLL_EDGE) window.scrollBy(0, -SCROLL_STEP);
            if (y > window.innerHeight - SCROLL_EDGE) {
                window.scrollBy(0, SCROLL_STEP);
            }
            let previous = row.previousElementSibling;
            while (previous && y < middle(previous)) {
                row.after(previous);
                previous = row.previousElementSibling;
            }
            let next = row.nextElementSibling;
            while (next && y > middle(next)) {
                row.before(next);
                next = row.nextElementSibling;
            }
            frame = window.requestAnimationFrame(step);
        }

        function track(moveEvent) {
            y = moveEvent.clientY;
        }

        function finish(endEvent) {
            window.cancelAnimationFrame(frame);
            handle.removeEventListener("pointermove", track);
            handle.removeEventListener("pointerup", finish);
            handle.removeEventListener("pointercancel", finish);
            row.classList.remove("dragging");

            if (endEvent.type === "pointercancel") {
                list.replaceChildren(...originalOrder);
                return;
            }
            const index = [...list.children].indexOf(row);
            if (index !== originalOrder.indexOf(row)) {
                onMove(row.dataset.id, index);
            }
        }

        handle.addEventListener("pointermove", track);
        handle.addEventListener("pointerup", finish);
        handle.addEventListener("pointercancel", finish);
    });
}

function middle(element) {
    const { top, height } = element.getBoundingClientRect();
    return top + height / 2;
}
