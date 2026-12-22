#!/usr/bin/env node
// Prints the CHANGELOG section of one version, to be used as the notes of its GitHub release.
//   node scripts/release-notes.js 1.0.0        (v1.0.0 is read the same way)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// A release page has no folder to start from: a link to a file of the repository is pointed at that file as the tag holds it.
const releaseNotes = (changelog, version, repositoryUrl) => {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `## ${version}` || line.startsWith(`## ${version} `));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  const section = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  return section.replace(/\]\((?![a-z]+:|#)([^)\s]+)\)/gi, `](${repositoryUrl}/blob/v${version}/$1)`);
};

const main = (args) => {
  const version = String(args[0] || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) { console.error('release-notes: usage: node scripts/release-notes.js <version, such as 1.0.0>'); return 1; }
  const { repository } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const repositoryUrl = repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
  const notes = releaseNotes(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version, repositoryUrl);
  if (!notes) { console.error(`release-notes: CHANGELOG.md has no section for ${version}`); return 1; }
  console.log(notes);
  return 0;
};

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { releaseNotes };
