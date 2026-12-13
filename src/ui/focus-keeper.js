/**
 * Keeps keyboard focus in place when a group of buttons is redrawn.
 *
 * The timer controls are rebuilt every time the timer changes state (Start becomes Pause and
 * Stop), and they are rebuilt disabled while a command is on its way. A focused button that is
 * replaced takes keyboard focus with it, which sends a keyboard or screen-reader user back to the
 * top of the page after every press. The keeper remembers which button had focus, by position, and
 * hands focus to the button now in that place as soon as it can take it.
 *
 * It only acts when focus was really lost: if the user has moved on to something else in the
 * meantime, it leaves focus alone.
 *
 * @param {HTMLElement} container the element whose buttons are redrawn
 * @returns {{redraw: (draw: () => void) => void}}
 */
export function createFocusKeeper(container) {
  // Position of the button that had focus and has not got it back yet; -1 for none.
  let wanted = -1;

  const buttons = () => [...container.querySelectorAll('button')];

  // A disabled or removed element can still be reported as the active one, so check for those.
  function focusIsLost() {
    const active = document.activeElement;
    return !active || active === document.body || active.disabled === true || !active.isConnected;
  }

  return {
    /** Runs `draw` (which replaces the buttons) and then puts focus back if it was lost. */
    redraw(draw) {
      const index = buttons().indexOf(document.activeElement);
      if (index >= 0) wanted = index;

      draw();

      if (wanted < 0) return;
      if (!focusIsLost()) {
        wanted = -1; // the user has moved on; never take focus back
        return;
      }
      const now = buttons();
      const target = now[Math.min(wanted, now.length - 1)];
      // While a command is pending the new buttons are disabled; keep waiting for the next draw.
      if (target && !target.disabled) {
        target.focus();
        wanted = -1;
      }
    },
  };
}
