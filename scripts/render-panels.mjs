/**
 * Renders the walkthrough's captured responses as SVG panels for the README.
 *
 * Every character on a panel comes from a JSON block already in `docs/demo.md`: this script reads that file, picks the
 * blocks it needs and draws them. It never types a number of its own, so a panel cannot drift from the response it
 * claims to show. Each panel says on its face that it is a rendering, not a screenshot of a running system.
 *
 *   node scripts/render-panels.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/** `--demo <path>` and `--out <dir>` exist so the suite can run this into a temporary directory and compare. */
function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 || index + 1 >= process.argv.length ? fallback : process.argv[index + 1];
}

const demoPath = argument('demo', 'docs/demo.md');
const outDir = argument('out', 'docs/panels');
const demo = readFileSync(resolve(demoPath), 'utf8');

/** Pulls every fenced json block out of the walkthrough, in order, with the heading it sits under. */
function blocks() {
  const found = [];
  let heading = '';
  const lines = demo.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('## ')) {
      heading = line.slice(3).trim();
    }
    if (line.trim() === '```json') {
      const body = [];
      index += 1;
      while (index < lines.length && lines[index].trim() !== '```') {
        body.push(lines[index]);
        index += 1;
      }
      found.push({ heading, json: JSON.parse(body.join('\n')) });
    }
  }
  return found;
}

const captured = blocks();

function blockFor(prefix) {
  const match = captured.find((entry) => entry.heading.toLowerCase().startsWith(prefix));
  if (!match) {
    throw new Error(`docs/demo.md has no captured response under a heading starting "${prefix}"`);
  }
  return match.json;
}

/** Formats one line the way a terminal shows it: the label, then the value, aligned. */
function row(label, value) {
  return `${label.padEnd(22)}${value}`;
}

const PANELS = [
  {
    file: 'sale.svg',
    title: 'A sale, paid cash',
    command: 'POST /branches/:id/sales',
    lines: () => {
      const sale = blockFor('4. a sale').data;
      return [
        row('status', sale.status),
        row('subtotal', `${sale.subtotal} EGP`),
        row('discount', `${sale.discountTotal} EGP`),
        row('total', `${sale.total} EGP`),
        row('line', `${sale.lines[0].quantity} x ${sale.lines[0].productName}`),
        row('unit price', `${sale.lines[0].unitPrice} EGP`),
        row('paid', `${sale.payments[0].method} ${sale.payments[0].amount} EGP`),
      ];
    },
  },
  {
    file: 'batches.svg',
    title: 'What is on the shelf, soonest expiry first',
    command: 'GET /branches/:id/stock/batches',
    lines: () => {
      const batches = blockFor('3. what is on the shelf').data;
      const rows = batches.map(
        (batch) =>
          `${batch.batchNumber.padEnd(10)}${batch.expiryDate}  ${batch.quantity.padStart(7)}  ${
            batch.expired ? 'EXPIRED' : ''
          }`,
      );
      return [`${'batch'.padEnd(10)}${'expires'.padEnd(12)}${'qty'.padStart(7)}`, ...rows];
    },
  },
  {
    file: 'day-close.svg',
    title: "The day's close",
    command: 'GET /reports/branches/:id/day-close',
    lines: () => {
      const close = blockFor('6. the day').data;
      return [
        row('day', close.day),
        row('sales', String(close.saleCount)),
        row('net', `${close.net} EGP`),
        row('cash taken', `${close.taken.cash} EGP`),
        row('card taken', `${close.taken.card} EGP`),
        row('refunded', `${close.refunded.total} EGP`),
        row('expenses', `${close.expenses.total} EGP`),
        row('cash expected', `${close.cashExpected} EGP`),
        row('untendered', `${close.untendered} EGP`),
      ];
    },
  },
  {
    file: 'reconciliation.svg',
    title: 'The shelf against its batches',
    command: 'GET /branches/:id/stock/reconciliation',
    lines: () => {
      const reconciliation = blockFor('8. does the shelf').data;
      return [
        row('products checked', String(reconciliation.productsChecked)),
        row('disagreements', String(reconciliation.mismatchCount)),
        row('page cut', String(reconciliation.truncated)),
        row('rows', reconciliation.rows.length === 0 ? 'none' : String(reconciliation.rows.length)),
      ];
    },
  },
];

const WIDTH = 820;
const LINE_HEIGHT = 26;
const HEADER = 152;

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

mkdirSync(resolve(outDir), { recursive: true });

for (const panel of PANELS) {
  const lines = panel.lines();
  const height = HEADER + lines.length * LINE_HEIGHT + 44;
  const body = lines
    .map(
      (line, index) =>
        `<text x="28" y="${HEADER + index * LINE_HEIGHT}" class="mono">${escapeXml(line)}</text>`,
    )
    .join('\n  ');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${escapeXml(panel.title)}">
  <style>
    .bg { fill: #0d1117; }
    .bar { fill: #161b22; }
    .title { fill: #e6edf3; font-family: -apple-system, Segoe UI, Helvetica, Arial, sans-serif; font-size: 19px; font-weight: 600; }
    .cmd { fill: #7d8590; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; }
    .mono { fill: #e6edf3; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 15px; }
    .note { fill: #7d8590; font-family: -apple-system, Segoe UI, Helvetica, Arial, sans-serif; font-size: 12px; }
    .dot { fill: #30363d; }
  </style>
  <rect class="bg" width="${WIDTH}" height="${height}" rx="10" />
  <rect class="bar" width="${WIDTH}" height="34" rx="10" />
  <rect class="bar" y="24" width="${WIDTH}" height="10" />
  <circle class="dot" cx="22" cy="17" r="5" />
  <circle class="dot" cx="42" cy="17" r="5" />
  <circle class="dot" cx="62" cy="17" r="5" />
  <text x="28" y="66" class="title">${escapeXml(panel.title)}</text>
  <text x="28" y="90" class="cmd">${escapeXml(panel.command)}</text>
  <text x="28" y="112" class="note">The real response, rendered. Not a screenshot of a running system.</text>
  <line x1="20" y1="132" x2="${WIDTH - 20}" y2="132" stroke="#21262d" />
  ${body}
  <text x="28" y="${height - 16}" class="note">Captured from this repository on 31 December 2026. docs/demo.md has the full walkthrough.</text>
</svg>
`;

  writeFileSync(resolve(outDir, panel.file), svg);
  console.log(`docs/panels/${panel.file}`, `${WIDTH}x${height}`, lines.length, 'lines');
}
