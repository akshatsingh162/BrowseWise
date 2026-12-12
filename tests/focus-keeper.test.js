// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { createFocusKeeper } from '../src/ui/focus-keeper.js';

let container;

const draw =
  (...specs) =>
  () =>
    container.replaceChildren(
      ...specs.map(({ text, disabled = false }) => {
        const button = document.createElement('button');
        button.textContent = text;
        button.disabled = disabled;
        return button;
      }),
    );
const buttons = () => [...container.querySelectorAll('button')];

beforeEach(() => {
  document.body.innerHTML = '<button id="outside">outside</button><div id="box"></div>';
  container = document.getElementById('box');
});

describe('focus keeper', () => {
  it('puts focus back on the button now in the same place', () => {
    const keeper = createFocusKeeper(container);
    keeper.redraw(draw({ text: 'Start' }, { text: 'Other' }));
    buttons()[0].focus();
    keeper.redraw(draw({ text: 'Pause' }, { text: 'Stop' }));
    expect(document.activeElement).toBe(buttons()[0]);
    expect(document.activeElement.textContent).toBe('Pause');
  });

  it('uses the last button when there are fewer than before', () => {
    const keeper = createFocusKeeper(container);
    keeper.redraw(draw({ text: 'Pause' }, { text: 'Stop' }));
    buttons()[1].focus();
    keeper.redraw(draw({ text: 'Start' }));
    expect(document.activeElement.textContent).toBe('Start');
  });

  it('waits through disabled redraws and focuses the button once it is enabled', () => {
    const keeper = createFocusKeeper(container);
    keeper.redraw(draw({ text: 'Start' }));
    buttons()[0].focus();
    keeper.redraw(draw({ text: 'Start', disabled: true })); // a command is pending
    expect(document.activeElement).toBe(document.body);
    keeper.redraw(draw({ text: 'Pause', disabled: true })); // the answer has arrived, still pending
    expect(document.activeElement).toBe(document.body);
    keeper.redraw(draw({ text: 'Pause' })); // finished
    expect(document.activeElement.textContent).toBe('Pause');
  });

  it('never takes focus from something the user moved to in the meantime', () => {
    const keeper = createFocusKeeper(container);
    keeper.redraw(draw({ text: 'Start' }));
    buttons()[0].focus();
    keeper.redraw(draw({ text: 'Start', disabled: true }));
    const outside = document.getElementById('outside');
    outside.focus();
    keeper.redraw(draw({ text: 'Pause' }));
    expect(document.activeElement).toBe(outside);
    // ...and it has forgotten the old position, so a later redraw does not take focus either.
    outside.blur();
    keeper.redraw(draw({ text: 'Stop' }));
    expect(document.activeElement).toBe(document.body);
  });

  it('does nothing when focus was never on one of its buttons', () => {
    const keeper = createFocusKeeper(container);
    keeper.redraw(draw({ text: 'Start' }));
    keeper.redraw(draw({ text: 'Pause' }));
    expect(document.activeElement).toBe(document.body);
  });

  it('treats a disabled button that is still reported as active as lost focus', () => {
    const keeper = createFocusKeeper(container);
    keeper.redraw(draw({ text: 'Start' }));
    const first = buttons()[0];
    first.focus();
    // Some engines keep a disabled button as document.activeElement; simulate by redrawing in place.
    keeper.redraw(() => {
      first.disabled = true;
    });
    keeper.redraw(() => {
      first.disabled = false;
    });
    expect(document.activeElement).toBe(first);
  });
});
