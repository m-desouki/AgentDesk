// The pictures a card names (card.js "pictures"): project-relative paths of image files under backlog/docs. The page shows no
// picture: it has one button per file that copies the command that opens it.
const fs = require('fs');
const path = require('path');
const { isInside } = require('./path-rules');

const PICTURES = { items: 6, length: 300 };
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
// A newline or another control character in a pasted command would run what follows it.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

// The path is pasted into a shell, and no one quoting holds in all of them (cmd, PowerShell, sh): these are not taken in a
// picture's name or folders. The project's own folder is not ours to name; the page quotes the whole path.
const SHELL_SIGNS = /[$`%&"'\u201c\u201d\u201e\u2018\u2019\u201a\u201b!^;|<>()]/;
const hasShellSign = (text) => SHELL_SIGNS.test(text) || CONTROL.test(text);
const docsDir = (config) => path.join(config.backlogDir, 'docs');
// The absolute path of a stored picture, or '' for one that does not name an image under backlog/docs. No disk access.
const locate = (config, said) => {
  if (typeof said !== 'string' || !said || said.length > PICTURES.length || path.isAbsolute(said) || hasShellSign(said) || !IMAGE.test(said)) return '';
  const full = path.resolve(config.root, said);
  return isInside(docsDir(config), full) ? full : '';
};

// What opening the file would really open: the end of its links, which has to be an image file under backlog/docs itself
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
    if (!full || !realImage(config, full)) return { error: `"pictures": ${JSON.stringify(String(said).slice(0, 100))} is not an existing image file (png, jpg, gif, webp, svg) under ${folder}, written relative to the project root` };
    const stored = path.relative(config.root, full).split(path.sep).join('/');
    if (!pictures.includes(stored)) pictures.push(stored);
  }
  return { pictures };
};

// The stored list -> [{ name, path }] for the page, the path being the real one. Checked again: details.json is a file anyone
// can edit, and a link may point elsewhere since.
const shownPictures = (config, stored) => (Array.isArray(stored) ? stored.slice(0, PICTURES.items) : [])
  .map((said) => locate(config, said)).filter(Boolean)
  .map((full) => ({ name: path.basename(full), path: realImage(config, full) }))
  .filter((picture) => picture.path);

module.exports = { checkPictures, shownPictures };
