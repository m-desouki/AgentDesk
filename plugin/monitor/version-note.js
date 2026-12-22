// For monitor_status: says once a session that the code asking is older than the running server (lib/server-version.js).
require('./lib/node-version').requireNode();
const { olderPluginNote } = require('./lib/server-version');
const { sessionIdIn } = require('./lib/session-binding');
const config = require('./lib/config').loadConfigOrExit('version-note');

olderPluginNote(config, sessionIdIn() || 'session').then((note) => { if (note) console.log(note); });
