// Preload for a test: removing anything directly inside a compare-page temp folder fails the way a cache Chrome still writes does.
const fs = require('fs');
const path = require('path');
const rmSync = fs.rmSync;
fs.rmSync = (at, ...rest) => {
  if (path.basename(path.dirname(String(at))).startsWith('agentdesk-compare-')) {
    const error = new Error(`ENOTEMPTY: directory not empty, rmdir '${path.join(String(at), 'profile', 'Default', 'Cache')}'`);
    error.code = 'ENOTEMPTY';
    throw error;
  }
  return rmSync(at, ...rest);
};
