// ============================================================================
// Personal Network — 3-Snap-State Bottom Sheet Controller
// States: "closed" | "peek" (~42% height) | "full" (~96% height)
// Supports touch, Apple Pencil, trackpad, and mouse dragging via Pointer Events.
// ============================================================================

export class BottomSheetController {
  constructor(sheetEl, dragZoneEl, backdropEl, callbacks = {}) {
    this.sheet = sheetEl;
    this.dragZone = dragZoneEl;
    this.backdrop = backdropEl;
    this.onStateChange = callbacks.onStateChange || (() => {});

    this.state = "closed";
    this.dragging = false;
    this.startY = 0;
    this.startTranslateY = 0;
    this.lastY = 0;
    this.lastTime = 0;
    this.velocity = 0;
    this.currentTranslateY = 0;

    this.bindEvents();
  }

  getSheetHeight() {
    return this.sheet.offsetHeight || window.innerHeight * 0.96;
  }

  getSnapOffsets() {
    const h = this.getSheetHeight();
    const peekVisible = Math.max(260, Math.min(window.innerHeight * 0.42, 380));
    return {
      full: 0,
      peek: Math.max(120, h - peekVisible),
      closed: h + 40,
    };
  }

  getPeekVisibleHeight() {
    const offsets = this.getSnapOffsets();
    return Math.max(0, this.getSheetHeight() - offsets.peek);
  }

  setState(nextState) {
    this.state = nextState;
    const offsets = this.getSnapOffsets();
    const y = offsets[nextState] ?? offsets.closed;

    this.sheet.dataset.state = nextState;
    this.sheet.setAttribute("aria-hidden", nextState === "closed" ? "true" : "false");
    this.sheet.classList.remove("is-dragging");
    this.sheet.style.transform = `translate(-50%, ${y}px)`;
    this.currentTranslateY = y;

    this.backdrop.classList.toggle("is-peek", nextState === "peek");
    this.backdrop.classList.toggle("is-full", nextState === "full");
    this.backdrop.setAttribute("aria-hidden", nextState === "closed" ? "true" : "false");

    this.onStateChange(nextState, nextState === "peek" ? this.getPeekVisibleHeight() : 0);
  }

  toggleExpand() {
    if (this.state === "peek") {
      this.setState("full");
    } else if (this.state === "full") {
      this.setState("peek");
    }
  }

  close() {
    this.setState("closed");
  }

  bindEvents() {
    this.dragZone.addEventListener("pointerdown", (e) => {
      // Allow buttons inside drag zone header (expand / close) to click normally
      if (e.target.closest("button")) return;
      if (this.state === "closed") return;

      this.dragging = true;
      this.startY = e.clientY;
      this.lastY = e.clientY;
      this.lastTime = performance.now();
      this.velocity = 0;

      const offsets = this.getSnapOffsets();
      this.startTranslateY = offsets[this.state] ?? offsets.peek;
      this.sheet.classList.add("is-dragging");
      try {
        this.dragZone.setPointerCapture(e.pointerId);
      } catch {
        // Ignore on unsupported devices
      }
    });

    this.dragZone.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      const dy = e.clientY - this.startY;
      const now = performance.now();
      const dt = Math.max(1, now - this.lastTime);
      this.velocity = (e.clientY - this.lastY) / dt; // px/ms
      this.lastY = e.clientY;
      this.lastTime = now;

      const offsets = this.getSnapOffsets();
      // Slight rubber-band resistance above full snap
      let nextY = this.startTranslateY + dy;
      if (nextY < 0) nextY = nextY * 0.22;
      nextY = Math.min(nextY, offsets.closed);

      this.currentTranslateY = nextY;
      this.sheet.style.transform = `translate(-50%, ${nextY}px)`;
    });

    const endDrag = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.sheet.classList.remove("is-dragging");

      const offsets = this.getSnapOffsets();
      const y = this.currentTranslateY;
      const v = this.velocity;

      // Velocity flick detection
      if (v > 0.55) {
        if (this.state === "full") {
          this.setState("peek");
        } else {
          this.setState("closed");
        }
        return;
      }
      if (v < -0.55) {
        this.setState("full");
        return;
      }

      // Snap to nearest position
      const distFull = Math.abs(y - offsets.full);
      const distPeek = Math.abs(y - offsets.peek);
      const distClosed = Math.abs(y - offsets.closed);

      const min = Math.min(distFull, distPeek, distClosed);
      if (min === distFull) {
        this.setState("full");
      } else if (min === distPeek) {
        this.setState("peek");
      } else {
        this.setState("closed");
      }
    };

    this.dragZone.addEventListener("pointerup", endDrag);
    this.dragZone.addEventListener("pointercancel", endDrag);

    // Tapping backdrop closes sheet
    this.backdrop.addEventListener("click", () => {
      if (this.state !== "closed") this.close();
    });

    // Recompute snap offsets cleanly on iPad rotation / window resize
    window.addEventListener("resize", () => {
      if (this.state !== "closed") {
        this.setState(this.state);
      }
    });
  }
}
