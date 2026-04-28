const os = require('os');
const path = require('path');

const DATA_HOME = process.env.GREASYFORK_PUBLISHER_HOME
  ? path.resolve(process.env.GREASYFORK_PUBLISHER_HOME)
  : path.join(process.env.LOCALAPPDATA || os.homedir(), 'GreasyForkPublisher');

const AUTOMATION_DIR = path.join(DATA_HOME, 'automation');
const LEGACY_AUTOMATION_DIR = path.join(__dirname, '.automation');

module.exports = {
  DATA_HOME,
  AUTOMATION_DIR,
  LEGACY_AUTOMATION_DIR,
};
