// The pictures a card names (card.js "pictures"): project-relative paths of image files under backlog/docs. The page draws one
// button per picture (decision-365): the server opens the file in the system's photos app (/api/picture/open), and an SVG,
// which is never handed to the system, is a link to the sandboxed /api/picture. Only the files a card lists are served or opened.
const fs = require('fs');
const { execFile } = require('child_process');
const path = require('path');
const { isInside } = require('./path-rules');

const PICTURES = { items: 6, length: 300 };
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

// Signs a shell could read as a command, and control characters (a newline among them), are not taken in a picture's name or
// folders.
const SHELL_SIGNS = /[$`%&"'\u201c\u201d\u201e\u2018\u2019\u201a\u201b!^;|<>()]/;
const hasShellSign = (text) => SHELL_SIGNS.test(text) || CONTROL.test(text);
const docsDir = (config) => path.join(config.backlogDir, 'docs');
// The absolute path of a stored picture, or '' for one that does not name an image under backlog/docs. No disk access.
const locate = (config, said) => {
  if (typeof said !== 'string' || !said || said.length > PICTURES.length || path.isAbsolute(said) || hasShellSign(said) || !IMAGE.test(said)) return '';
  const full = path.resolve(config.root, said);
  return isInside(docsDir(config), full) ? full : '';
};

// What reading the file would really read: the end of its links, which has to be an image file under backlog/docs itself
// ("shot.png" may be a link to a script). '' when it is not, or there is no such file.
const realImage = (config, full) => {
  try {
    const real = fs.realpathSync(full);
    const docs = fs.realpathSync(docsDir(config));
    const isImage = isInside(docs, real) && IMAGE.test(real) && !hasShellSign(path.relative(docs, real)) && fs.statSync(real).isFile();
    return isImage ? real : '';
  } catch { return ''; }
};

// What card.js was given -> { pictures } to store (each once), or { error } for the first thing that is wrong.
const checkPictures = (config, given) => {
  const folder = path.relative(config.root, docsDir(config)).split(path.sep).join('/');
  if (!Array.isArray(given) || given.length > PICTURES.items) return { error: `"pictures" must be a list of at most ${PICTURES.items} paths of image files under ${folder}` };
  const pictures = [];
  for (const said of given) {
    if (typeof said === 'string' && hasShellSign(said)) return { error: `"pictures": ${JSON.stringify(said.slice(0, 100))} has a character a shell could read as a command (one of $ \` % & " ' ! ^ ; | < > ( ), a curly quote or a control character): rename the file` };
    const full = locate(config, said);
    if (!full || !realImage(config, full)) return { error: `"pictures": ${JSON.stringify(String(said).slice(0, 100))} is not an existing image file (png, jpg, gif, webp, svg) under ${folder}, written relative to the project root. Do not copy it there yourself: have the agent that made it save it under ${folder}/mockups/task-<n>/` };
    const stored = path.relative(config.root, full).split(path.sep).join('/');
    if (!pictures.includes(stored)) pictures.push(stored);
  }
  return { pictures };
};

// The stored list -> [{ name, said, path }]: the name, the stored path and the real file. Checked again: details.json is a file
// anyone can edit, and a link may point elsewhere since.
const shownPictures = (config, stored) => (Array.isArray(stored) ? stored.slice(0, PICTURES.items) : [])
  .map((said) => ({ said, full: locate(config, said) })).filter(({ full }) => full)
  .map(({ said, full }) => ({ name: path.basename(full), said, path: realImage(config, full) }))
  .filter((picture) => picture.path);

// The real file of the picture `said`, when a card of `details` lists exactly that text; '' for anything else. The text asked
// for is only compared, never resolved: what is opened is what the card stored.
const listedPicture = (config, details, said) => {
  const lists = Object.values(details || {}).map((entry) => entry?.pictures).filter(Array.isArray);
  const found = lists.map((list) => shownPictures(config, list).find((picture) => picture.said === said)).find(Boolean);
  return found ? found.path : '';
};

// The content type comes from the real file's extension, from this list alone.
const PICTURE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const pictureType = (file) => PICTURE_TYPES[path.extname(file).toLowerCase()];
const PICTURE_MAX_BYTES = 20 * 1024 * 1024;

// Hands a picture to the system's photos app: the program gets the file's absolute path as its one argument, no shell. Never
// an SVG: the system may open it in a browser, where its scripts run. `opener`: another program, given only by the server's
// own start (AGENTDESK_PICTURE_OPENER, for tests); nothing a request sends reaches it.
const OPENABLE = /\.(png|jpe?g|gif|webp)$/i;
const isOpenable = (file) => typeof file === 'string' && OPENABLE.test(file);
const OPENERS = { darwin: '/usr/bin/open', win32: 'explorer.exe' };
const openInViewer = (file, { platform = process.platform, opener = '', run = execFile, waitMs = 5000 } = {}) => new Promise((resolve) => {
  if (!isOpenable(file) || !path.isAbsolute(file)) return resolve(false);
  // an opener that stays while its viewer is open counts as opened; it is not killed
  const timer = setTimeout(() => resolve(true), waitMs);
  const done = (opened) => { clearTimeout(timer); resolve(opened); };
  // explorer.exe ends with 1 even when it opened the file
  try { run(opener || OPENERS[platform] || 'xdg-open', [file], (error) => done(!error || (platform === 'win32' && error.code === 1))); } catch { done(false); }
});

module.exports = { openInViewer, isOpenable, checkPictures, shownPictures, listedPicture, pictureType, PICTURE_MAX_BYTES };
