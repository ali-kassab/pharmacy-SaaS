import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The README's panels, against the walkthrough they claim to show.
 *
 * A picture that no longer matches the data it is drawn from is worse than no picture, because it is believed. The
 * renderer reads `docs/demo.md` and draws; this suite runs it into a temporary directory and compares the result with the
 * four files in the repository, so a response that changes without the panels being re-rendered fails the build.
 */
const ROOT = join(__dirname, '..', '..');
const PANELS = ['sale.svg', 'batches.svg', 'day-close.svg', 'reconciliation.svg'];

function render(args: string[], cwd = ROOT): void {
  execFileSync('node', ['scripts/render-panels.mjs', ...args], { cwd, stdio: 'pipe' });
}

describe('the README panels', () => {
  it('match what the renderer draws from the walkthrough', () => {
    const out = mkdtempSync(join(tmpdir(), 'panels-'));

    render(['--out', out]);

    for (const panel of PANELS) {
      const rendered = readFileSync(join(out, panel), 'utf8');
      const committed = readFileSync(join(ROOT, 'docs', 'panels', panel), 'utf8');
      // A stale panel is the failure this test exists for, so the message names the file and what to do.
      expect({ panel, matches: rendered === committed }).toEqual({ panel, matches: true });
    }
  });

  it('refuses to draw a panel when the walkthrough loses a response it needs', () => {
    const directory = mkdtempSync(join(tmpdir(), 'panels-'));
    const demo = readFileSync(join(ROOT, 'docs', 'demo.md'), 'utf8');
    const withoutTheSale = demo.replace('## 4. A sale, paid cash', '## A sale, no longer captured');
    writeFileSync(join(directory, 'demo.md'), withoutTheSale);

    expect(() => render(['--demo', join(directory, 'demo.md'), '--out', directory])).toThrow();
  });
});
