// Bridge for tools/calendar_check.py: runs the questions it is given
// through the real static/engine.js, so the checker and the preview use
// the game's own logic instead of a Python copy that could drift.
// stdin:  JSON array of questions
// stdout: JSON array, one entry per question:
//   { played: <question as the daily client shows it, after imperializeQuestion>,
//     choices: [values], labels: [card text players see] }   // [] for map
const engine = require('../static/engine.js');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const out = JSON.parse(raw).map((q) => {
    try {
      const played = engine.imperializeQuestion(q);
      const cards = played.type === 'map' ? [] : engine.defaultChoices(played);
      return { played, choices: cards.map((c) => c.value), labels: cards.map((c) => c.label) };
    } catch (err) {
      return { error: String(err && err.message || err) };
    }
  });
  process.stdout.write(JSON.stringify(out));
});
