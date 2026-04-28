const fs = require('fs');
const path = require('path');

const AUTOMATION_DIR = path.join(__dirname, '.automation');
const STATUS_DIR = path.join(AUTOMATION_DIR, 'status');

function getLatestStatusFile() {
  if (!fs.existsSync(STATUS_DIR)) {
    throw new Error('No Greasy Fork status directory was found.');
  }

  const files = fs
    .readdirSync(STATUS_DIR)
    .filter((file) => file.endsWith('.json'))
    .map((file) => {
      const fullPath = path.join(STATUS_DIR, file);
      const stats = fs.statSync(fullPath);
      return {
        fullPath,
        modifiedAt: stats.mtimeMs,
      };
    })
    .sort((left, right) => right.modifiedAt - left.modifiedAt);

  if (files.length === 0) {
    throw new Error('No Greasy Fork status files were found.');
  }

  return files[0].fullPath;
}

function main() {
  const command = (process.argv[2] || '').trim().toLowerCase();
  if (!['submit', 'cancel'].includes(command)) {
    throw new Error('Usage: node greasyfork-command.js <submit|cancel>');
  }

  const statusPath = getLatestStatusFile();
  const status = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  if (!status.commandPath) {
    throw new Error(`Status file does not include commandPath: ${statusPath}`);
  }

  fs.mkdirSync(path.dirname(status.commandPath), { recursive: true });
  fs.writeFileSync(status.commandPath, command, 'utf8');
  process.stdout.write(`${command} -> ${status.commandPath}`);
}

main();
