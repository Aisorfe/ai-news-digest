const {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { join } = require('node:path');

const logPath = 'logs/rss-worker.log';
let contents;
try {
  contents = readFileSync(logPath, 'utf8');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.log('RSS worker log does not exist.');
  process.exit(0);
}

const cutoff = Date.now() - 24 * 60 * 60 * 1000;
const lines = contents.split('\n').filter((line) => line.trim());
const retained = lines.filter((line) => {
  const { timestamp } = JSON.parse(line);
  if (!Number.isFinite(timestamp)) throw new Error('Invalid log timestamp');
  return timestamp >= cutoff;
});

const tempDir = mkdtempSync('logs/.rss-worker-clean-');
try {
  const tempLog = join(tempDir, 'rss-worker.log');
  writeFileSync(tempLog, retained.map((line) => line + '\n').join(''), {
    mode: 0o600,
  });
  renameSync(tempLog, logPath);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
console.log(
  `Removed ${lines.length - retained.length} entries, kept ${retained.length}.`,
);
