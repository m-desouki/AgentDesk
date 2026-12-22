// The known word a misspelled one most likely means, or ''. For a command name and a config key. No dependencies.
const MAX_LENGTH = 40; // nothing known is longer: a longer word is not a slip of the finger

// How many letters to add, drop, change or swap with their neighbour to get from a to b.
const editsBetween = (a, b) => {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + change);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
};

const nearestWord = (word, known) => {
  const wanted = String(word).toLowerCase();
  if (wanted.length > MAX_LENGTH) return '';
  const [best] = known.map((name) => ({ name, edits: editsBetween(wanted, name.toLowerCase()) })).sort((a, b) => a.edits - b.edits);
  return best && best.edits <= Math.max(1, Math.floor(best.name.length / 3)) ? best.name : '';
};

module.exports = { nearestWord };
