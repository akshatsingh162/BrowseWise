import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Static checks on the stylesheets. They cannot say how the pages look, but they guard the
 * promises that are easy to break by accident: motion is always optional, dialogs are solid,
 * and no rule uses a design token that does not exist.
 */

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const FILES = {
  tokens: 'src/ui/styles/tokens.css',
  base: 'src/ui/styles/base.css',
  components: 'src/ui/styles/components.css',
  ambient: 'src/ui/styles/ambient.css',
  dashboard: 'src/dashboard/styles/dashboard.css',
  popup: 'src/popup/popup.css',
};
const css = Object.fromEntries(Object.entries(FILES).map(([key, path]) => [key, read(path)]));

/** The text of every `@media` / `@supports` block, found by matching braces. */
function atRuleBlocks(source, header) {
  const blocks = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(header, from);
    if (start === -1) return blocks;
    const open = source.indexOf('{', start);
    let depth = 0;
    let end = open;
    for (; end < source.length; end += 1) {
      if (source[end] === '{') depth += 1;
      if (source[end] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(source.slice(open + 1, end));
    from = end;
  }
}

describe('motion is always optional', () => {
  const ambient = css.ambient;
  const gated = atRuleBlocks(ambient, '@media (prefers-reduced-motion: no-preference)').join('\n');
  // Everything outside the gated blocks.
  const ungated = atRuleBlocks(ambient, '@media (prefers-reduced-motion: no-preference)').reduce(
    (rest, block) => rest.replace(block, ''),
    ambient,
  );

  it('starts every animation inside a "no-preference" block', () => {
    const starters = /(^|[\s;{])animation(-name|-timeline)?\s*:/gm;
    // Keyframes and the reduced-motion reset are not animation starters.
    const outside = ungated.replace(/@keyframes[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
    expect(outside.match(starters) ?? []).toEqual([]);
    expect(gated.match(starters)?.length).toBeGreaterThanOrEqual(4);
  });

  it('guards scroll-driven animations with @supports, so older browsers show a still page', () => {
    expect(ambient).toContain('@supports (animation-timeline: scroll())');
    expect(ambient).toContain('@supports (animation-timeline: view())');
  });

  it('removes pointer offsets and transitions when reduced motion is requested', () => {
    const reduced = atRuleBlocks(ambient, '@media (prefers-reduced-motion: reduce)').join('\n');
    expect(reduced).toContain('translate: none');
    expect(reduced).toContain('transition: none');
  });

  it('hides the decoration when forced colours are on', () => {
    expect(atRuleBlocks(ambient, '@media (forced-colors: active)').join('\n')).toContain(
      'display: none',
    );
  });

  it('keeps the base reduced-motion rule', () => {
    expect(css.base).toContain('prefers-reduced-motion: reduce');
  });
});

describe('surfaces', () => {
  it('draws dialogs on a solid surface, so page text never shows through', () => {
    const modal = /\.db-modal \{[^}]*\}/.exec(css.dashboard)?.[0] ?? '';
    const background = /\n\s*background:([^;]*);/.exec(modal)?.[1] ?? '';
    // A glass gradient over a solid token: no translucent colour of its own.
    expect(background.trim()).toBe('var(--bw-glass), var(--bw-surface-raised)');
  });

  it('keeps the body transparent so the ambient background can show through it', () => {
    expect(/body \{[^}]*background:\s*transparent/s.test(css.base)).toBe(true);
  });

  it('uses the bundled font and no remote font or stylesheet', () => {
    expect(css.base).toContain("font-family: 'Plus Jakarta Sans'");
    expect(css.base).toContain('../fonts/plus-jakarta-sans-latin-wght-normal.woff2');
    for (const source of Object.values(css)) {
      // The SVG namespace inside an inline icon is a name, not a request.
      const withoutNamespace = source.replaceAll('http://www.w3.org/2000/svg', '');
      expect(withoutNamespace).not.toMatch(/@import|https?:\/\//);
    }
  });
});

describe('design tokens', () => {
  const defined = new Set();
  for (const source of Object.values(css)) {
    for (const match of source.matchAll(/(--bw-[a-z0-9-]+)\s*:/g)) defined.add(match[1]);
  }

  it('defines every --bw-* variable that any stylesheet uses', () => {
    const missing = new Set();
    for (const [file, source] of Object.entries(css)) {
      for (const match of source.matchAll(/var\((--bw-[a-z0-9-]+)/g)) {
        if (!defined.has(match[1])) missing.add(`${match[1]} (${file})`);
      }
    }
    expect([...missing]).toEqual([]);
  });

  it('has no leftover indigo accent', () => {
    for (const [file, source] of Object.entries(css)) {
      expect(source, file).not.toMatch(/7c6cf0|6d5de6|5f4fdb|a79df7|124,\s*108,\s*240/i);
    }
  });

  it('keeps the accent a 6-digit hex, which the chart theme needs to add transparency', () => {
    expect(/--bw-chart-accent:\s*#[0-9a-f]{6};/i.test(css.tokens)).toBe(true);
    expect(/--bw-accent:\s*#[0-9a-f]{6};/i.test(css.tokens)).toBe(true);
  });
});

describe('text stays readable while it moves', () => {
  /** Lowest opacity a keyframes block ever sets, ignoring comments. */
  const lowestOpacity = (name) => {
    const withoutComments = css.ambient.replace(/\/\*[\s\S]*?\*\//g, '');
    const block =
      new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`).exec(withoutComments)?.[1] ?? '';
    const values = [...block.matchAll(/opacity:\s*([\d.]+)/g)].map((match) => Number(match[1]));
    return Math.min(...values);
  };

  // A resting position part-way through a scroll effect is a real state (the user stops
  // scrolling), so the text in it must still meet the contrast requirement. Axe found a
  // header at 25% opacity failing it; 0.72 keeps the muted text colour above 4.5:1.
  it.each(['bw-rise', 'bw-header-exit'])('%s never fades below 0.7', (name) => {
    expect(lowestOpacity(name)).toBeGreaterThanOrEqual(0.7);
  });

  it('still fades fully in and out for the short, time-based effects that never rest', () => {
    // These play once and finish, so they cannot leave text half-faded.
    expect(lowestOpacity('bw-enter')).toBe(0);
    expect(lowestOpacity('bw-dock-in')).toBe(0);
  });
});

describe('danger button contrast', () => {
  // The state-contrast sweep measured the danger button at 3.74:1 on hover (text #f87171 over its own
  // red tint, on a lightened glass card). The text now has its own lighter token.
  const hex = (name) => {
    const value = new RegExp(`${name}:\\s*#([0-9a-f]{6})`, 'i').exec(css.tokens)?.[1] ?? '';
    return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
  };
  const luminance = ([r, g, b]) => {
    const f = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };

  it('uses the lighter danger text token', () => {
    const block = /(?:^|\n)\.bw-btn-danger \{([^}]*)\}/.exec(css.components)?.[1] ?? '';
    expect(block).toContain('color: var(--bw-danger-text)');
  });

  it('keeps that text above 4.5:1 on the hover tint over a lightened card', () => {
    const text = hex('--bw-danger-text');
    const red = hex('--bw-danger');
    const card = [44, 44, 52]; // about as light as the glass behind a button gets in the app
    const tint = red.map((channel, i) => channel * 0.22 + card[i] * 0.78);
    expect(ratio(text, tint)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(red, tint)).toBeLessThan(4.5); // the old colour would fail, so the token is needed
  });
});

describe('navigation dock', () => {
  // The selector must start the rule (at the beginning of a line), so ".dk-item" does not
  // match a later rule such as ".dk[data-hidden='true'] .dk-item".
  const rule = (selector) =>
    new RegExp(`(?:^|\\n)(${selector.replace(/[.]/g, '\\.')} \\{[^}]*\\})`).exec(
      css.dashboard,
    )?.[1] ?? '';

  it('has no bar: the wrapper and the row draw nothing, only the buttons do', () => {
    for (const selector of ['.dk-wrap', '.dk']) {
      const block = rule(selector);
      expect(block, selector).not.toBe('');
      expect(block, selector).not.toMatch(/background|border|box-shadow|backdrop-filter/);
    }
  });

  it('lets clicks through the wrapper and the row, and only the buttons take them', () => {
    expect(rule('.dk-wrap')).toContain('pointer-events: none');
    expect(rule('.dk')).toContain('pointer-events: none');
    expect(rule('.dk-item')).toContain('pointer-events: auto');
  });

  it('is fixed to the window, so the page keeps the whole width', () => {
    expect(rule('.dk-wrap')).toContain('position: fixed');
    expect(css.dashboard).not.toMatch(/\.db-sidebar|grid-template-columns:\s*\d+px\s+1fr/);
  });

  it('gives each button a blurred, mostly opaque backing, so text under it never competes with its icon', () => {
    const block = rule('.dk-item');
    expect(block).toContain('backdrop-filter');
    const alpha = Number(
      /background:\s*rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\s*\)/.exec(block)?.[1],
    );
    expect(alpha).toBeGreaterThanOrEqual(0.65);
  });

  it('keeps a focused control clear of the dock and the corner buttons (Focus Not Obscured)', () => {
    // The keyboard-sweep found a field scrolled to the window edge, directly under a dock button.
    // The dock is 46px tall and sits 20px from the bottom; the corner buttons end 52px from the top.
    const block =
      /(?:^|\n)html \{([^}]*)\}/.exec(css.dashboard.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1] ?? '';
    const px = (property) => Number(new RegExp(`${property}:\\s*(\\d+)px`).exec(block)?.[1] ?? 0);
    expect(px('scroll-padding-bottom')).toBeGreaterThanOrEqual(20 + 46 + 16);
    expect(px('scroll-padding-top')).toBeGreaterThanOrEqual(52 + 16);
  });

  it('does not let its entrance animation keep holding a value (that stopped the blur working)', () => {
    // Comments explain the rule and may use these very words, so they are not part of the check.
    const withoutComments = css.ambient.replace(/\/\*[\s\S]*?\*\//g, '');
    const entrance = /\.dk-wrap \{[^}]*animation:[^;]*;/.exec(withoutComments)?.[0] ?? '';
    expect(entrance).toContain('bw-dock-in');
    expect(entrance).toMatch(/backwards\s*;/);
    expect(entrance).not.toMatch(/\bboth\b|forwards/);
  });

  it('stays inside the window when hidden, and its invisible buttons do not catch clicks', () => {
    const hiddenRule = /\.dk\[data-hidden='true'\] \{[^}]*\}/.exec(css.dashboard)?.[0] ?? '';
    // Fully off-screen links made accessibility checkers read the dock's #links as skip links.
    expect(hiddenRule).not.toMatch(/100%/);
    const shift = Number(/translateY\((\d+)px\)/.exec(hiddenRule)?.[1]);
    expect(shift).toBeGreaterThan(0);
    expect(shift).toBeLessThan(60);
    expect(css.dashboard).toMatch(
      /\.dk\[data-hidden='true'\] \.dk-item \{[^}]*pointer-events: none/,
    );
  });

  it('keeps the dock reachable with the keyboard when it is hidden', () => {
    const hiddenRule = /\.dk\[data-hidden='true'\] \{[^}]*\}/.exec(css.dashboard)?.[0] ?? '';
    expect(hiddenRule).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });

  it('shows a clear focus ring on every dock and corner button', () => {
    expect(css.dashboard).toMatch(/\.dk-item:focus-visible \{[^}]*outline: 2px solid/);
    expect(css.dashboard).toMatch(/\.dk-corner:focus-visible \{[^}]*outline: 2px solid/);
  });
});
