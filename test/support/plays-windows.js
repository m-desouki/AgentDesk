// Preload for a test: this system says it is Windows. Its disk stays what it is, so the module of paths and files is loaded before
// (windows-disk.js plays the disk).
require('../../plugin/monitor/lib/platform/files');

Object.defineProperty(process, 'platform', { value: 'win32' });
