// Five Big Things — main game (daily + practice).
// Flow and scoring live in the shared core (engine.js); the question
// widgets live in the shared presentation layer (question-view.js).
// This file owns only what is specific to this mode: where questions
// come from, the daily lock, feedback copy, results, and sharing.
const $ = (s) => document.querySelector(s);
const state = { mode: 'daily', date: null, entered: [] };
const session = createSession();
const localKey = 'fivebigthings-daily-v3';
const earthTexture = 'https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/january/world.200401.3x5400x2700.jpg';
let view = null; // the mounted question presenter for the current question

function dateText() { return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()); }
// The player's local calendar date (YYYY-MM-DD) in their own timezone —
// NOT toISOString(), which is the UTC date and rolls the day over hours
// early or late depending on where the player lives.
function localDateText(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
async function api(path) {
  let response;
  try { response = await fetch(path); }
  catch (e) { throw new Error("Couldn't reach Five Big Things."); } // network down: the browser's own text ("Failed to fetch") means nothing to a player
  // Reading the body can fail too (the connection drops after the headers),
  // so decode it here where the failure turns into a readable error.
  let data = null;
  try { data = await response.json(); } catch (e) { data = null; }
  if (!response.ok) throw new Error((data && data.error) || 'Something went wrong. Please try again.');
  if (!data) throw new Error("Couldn't reach Five Big Things.");
  return data;
}

function renderQuestion() {
  const q = session.current(); if (!q) return;
  if (view && view.destroy) view.destroy();
  view = null;
  $('#mode-label').textContent = state.mode === 'daily' ? 'DAILY ROUND' : 'PRACTICE';
  $('#progress-label').textContent = `QUESTION ${String(session.index + 1).padStart(2, '0')} OF ${String(session.questions.length).padStart(2, '0')}`;
  $('#progress-fill').style.width = `${((session.index + 1) / session.questions.length) * 100}%`;
  const title = questionHeader(q, session.index, session.questions.length);
  $('#question-area').innerHTML = title + `<div id="answer-area"></div><div class="hint-row"><span id="hint-text"></span></div>`;
  $('#answer-feedback').classList.add('hidden');
  $('#submit-button').textContent = session.index === session.questions.length - 1 ? 'See my score ↗' : 'Lock in guess ↗';
  $('#submit-button').onclick = submitAnswer;
  $('#points-note').innerHTML = `Question ${session.index + 1}: up to <b>${maxPointsFor(session.index)} points</b>`;
  const area = $('#answer-area');
  if (q.type === 'map') {
    // The daily pin question is flat — simple and quick (Spencer,
    // 2026-11-26). The round, movable globe lives on /globe. The flat
    // map rotates daily through the world-map variants.
    const variant = mapVariantForDate(state.date || localDateText());
    view = mountMap(area, {
      texture: earthTexture,
      flatOnly: true,
      flatVariant: variant,
      variantLabel: variant.label,
      onPin: (coords) => {
        $('#hint-text').textContent = `Pin placed · ${coords.lat.toFixed(1)}°, ${coords.lng.toFixed(1)}°`;
        view.setInstruction('Pin placed · tap again to adjust');
      },
    });
  } else if (session.index < 2) {
    view = mountChoices(area, defaultChoices(q), { onPick: (value, label) => { $('#hint-text').textContent = `Selected: ${label}`; } });
  } else {
    view = mountInput(area, q, { onEnter: () => { if (!session.locked) submitAnswer(); } });
  }
}

function submitAnswer() {
  const q = session.current(), isChoice = session.index < 2;
  if (!q || !view) return; // nothing on screen yet (a round is still loading)
  let value, entered = null;
  if (q.type === 'map') value = view.read();
  else if (isChoice) { const raw = view.read(); value = raw === null ? null : Number(raw); }
  else { const r = view.read(); value = r.value; entered = r.entered; }
  if (value === null || value === undefined || value === '' || (q.type !== 'map' && (!Number.isFinite(Number(value)) || Number(value) < 0))) {
    $('#hint-text').textContent = q.type === 'map' ? 'Tap the map to place your pin first.' : isChoice ? 'Choose one of the four estimates.' : 'Enter a number to lock in your guess.';
    return;
  }
  const entry = session.submit(value); if (!entry) return;
  state.entered[session.index] = entered;
  const feedback = $('#answer-feedback'); feedback.classList.remove('hidden');
  feedback.innerHTML = answerFeedback(q, { ...entry, entered });
  if (q.type === 'map') { view.lock(); view.reveal(value, q.answer, { arc: true }); }
  $('#submit-button').textContent = session.index === session.questions.length - 1 ? 'Finish round ↗' : 'Next question ↗';
  $('#submit-button').onclick = nextQuestion;
}

function nextQuestion() {
  if (session.advance()) { renderQuestion(); return; }
  if (session.done) showResults();
}

function showResults() {
  const total = session.total();
  const panel = $('#result-panel'); panel.classList.remove('hidden');
  const breakdown = session.questions.map((q, i) => ({ title: q.title, points: session.answers[i].points, maxPoints: session.answers[i].maxPoints }));
  const rows = breakdown.map((item) => `<div class="result-line"><span>${item.title}</span><b>${item.points} / ${item.maxPoints}</b></div>`).join('');
  panel.innerHTML = `<div class="result-kicker">${state.mode === 'daily' ? 'TODAY, IN NUMBERS' : 'PRACTICE COMPLETE'}</div><div class="result-main"><h2>${total >= 800 ? 'Sharp eyes.' : total >= 500 ? 'Pretty good perspective.' : 'A world of things to learn.'}</h2><div class="result-score">${total}<span style="font:12px var(--mono);color:#c8d5c2"> / 1,000</span></div></div><div class="result-list">${rows}</div><div class="result-actions"><button class="button button-light" id="share-button">Share my score ↗</button>${state.mode === 'practice' ? '<button class="button button-outline" id="again-button">Another practice round</button>' : ''}</div>`;
  panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('#share-button').onclick = (e) => shareScore(total, breakdown, state.mode, e.currentTarget);
  if ($('#again-button')) $('#again-button').onclick = () => loadMode('practice');
  if (state.mode === 'daily') {
    // Save the answers and the questions as played (imperialized), so
    // the round can be reviewed later from the lock screen.
    const answers = session.answers.map((a, i) => ({ value: a.value, points: a.points, maxPoints: a.maxPoints, distanceKm: a.distanceKm, entered: state.entered[i] || null }));
    localStorage.setItem(localKey, JSON.stringify({ date: state.date || localDateText(), score: total, breakdown, answers, questions: session.questions }));
  }
}

async function shareScore(score, breakdown = session.questions.map((q, i) => ({ title: q.title, points: session.answers[i]?.points || 0, maxPoints: session.answers[i]?.maxPoints || maxPointsFor(i) })), mode = state.mode, button = null) {
  const shareDate = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric' }).format(new Date());
  const marks = breakdown.map((item) => {
    const result = Math.round(100 * item.points / item.maxPoints);
    const emoji = result >= 90 ? '🎯' : result >= 75 ? '🔥' : result >= 50 ? '🙂' : '🤔';
    return `${result}${emoji}`;
  }).join(' ');
  const round = mode === 'daily' ? '' : ' · Practice';
  const text = `${location.origin} ${shareDate}${round}\n${marks}\nFinal score: ${score}/1,000`;
  // The confirmation goes on the button that was pressed: #share-button
  // on the results panel, #resume-share on the same-day lock screen
  // (MB-099 — the lock screen has no #share-button, so a successful
  // share threw on null and showed "Could not share just now").
  const label = (text) => { const b = button || $('#share-button') || $('#resume-share'); if (b) b.textContent = text; };
  // Keep a copy of the full score text available in case a native share target
  // chooses to include only the link. The Web Share API leaves target behavior
  // up to the platform, so this gives every device the same pasteable result.
  const copied = navigator.clipboard?.writeText(text).then(() => true).catch(() => false);
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Five Big Things score', text });
      if (await copied) label('Score text copied too ✓');
    } else if (await copied) { label('Copied to clipboard ✓'); }
    else { throw new Error('Clipboard unavailable'); }
  } catch (e) { if (e.name !== 'AbortError') alert('Could not share just now.'); }
}

// Map feedback copy, shared by the live round and the review. The
// antipode line is Spencer's joke for a maximally wrong pin.
function mapReveal(distanceKm) {
  const km = Math.round(distanceKm).toLocaleString();
  return isAntipode(distanceKm)
    ? `You were ${km} km away — practically the exact antipode. You were so bad it is impressive.`
    : `You were ${km} km away.`;
}

function questionHeader(q, i, total) {
  const n = (k) => String(k).padStart(2, '0');
  return `<div class="question-heading"><span class="question-title">${q.title}</span><span class="q-number">${n(i + 1)} / ${n(total)}</span></div><h2 class="question-prompt">${q.prompt}</h2>`;
}

// The feedback line under a locked-in answer, shared by the live round
// and the review: the answer, the player's own-unit guess if they used
// one, the points, and the story behind the number.
function answerFeedback(q, a) {
  let reveal;
  if (q.type === 'map') reveal = mapReveal(a.distanceKm);
  else {
    reveal = `The answer: <strong>${unitLabel(q.answer, q.unit)}</strong>.`;
    if (a.entered) reveal += ` Your ${unitLabel(a.entered.amount, a.entered.unit)} = ${unitLabel(Math.round(a.value), q.unit)}.`;
  }
  return `${reveal} You earned <strong>${a.points} of ${a.maxPoints} points.</strong><br>${q.explanation}`;
}

// Structural check for a saved daily result: every field the lock
// screen, Share and Review actually read, with the review arrays
// present, nonempty and the same length as each other. A save that
// only parses as JSON but is shaped wrong (empty questions/answers,
// mismatched arrays, a missing answer value) would otherwise lock
// the round and then throw in Review — treat it as no save at all.
function isValidSavedDaily(saved) {
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const isPin = (v) => !!v && typeof v === 'object' && isNum(v.lat) && isNum(v.lng);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return false;
  if (typeof saved.date !== 'string' || !saved.date) return false;
  if (!isNum(saved.score)) return false;
  const { questions, answers, breakdown } = saved;
  if (!Array.isArray(questions) || questions.length === 0) return false;
  if (!Array.isArray(answers) || answers.length !== questions.length) return false;
  if (!Array.isArray(breakdown) || breakdown.length !== questions.length) return false;
  const validQuestion = (q) => {
    if (!q || typeof q !== 'object') return false;
    if (typeof q.title !== 'string' || typeof q.prompt !== 'string' || typeof q.explanation !== 'string') return false;
    if (q.type === 'map') return isPin(q.answer);
    return isNum(q.answer) && typeof q.unit === 'string';
  };
  const validAnswer = (a, q) => {
    if (!a || typeof a !== 'object') return false;
    if (!isNum(a.points) || !isNum(a.maxPoints)) return false;
    if (q.type === 'map') {
      if (!isPin(a.value) || !isNum(a.distanceKm)) return false;
    } else if (!isNum(a.value)) return false;
    if (a.entered != null) {
      if (typeof a.entered !== 'object' || !isNum(a.entered.amount) || typeof a.entered.unit !== 'string') return false;
    }
    return true;
  };
  const validBreakdown = (b) => !!b && typeof b === 'object' && typeof b.title === 'string' && isNum(b.points) && isNum(b.maxPoints);
  return questions.every(validQuestion)
    && answers.every((a, i) => validAnswer(a, questions[i]))
    && breakdown.every(validBreakdown);
}

// The saved daily result, or null when there is none or it can't be read
// (an older format, or storage edited by hand) — never a broken screen.
function readSavedDaily() {
  try {
    const saved = JSON.parse(localStorage.getItem(localKey) || 'null');
    return isValidSavedDaily(saved) ? saved : null;
  } catch { return null; }
}

// Practice draws whole past daily rounds (MB-109). The server tracks this
// browser's current cycle in an opaque token (`seen`); we store it with the
// round just played and send both back, so every round comes up once before
// any repeats, and a new cycle never opens with the round just played.
const practiceKey = 'fivebigthings-practice-v2';
function practiceState() {
  try { const s = JSON.parse(localStorage.getItem(practiceKey) || '{}'); return s && typeof s === 'object' ? s : {}; } catch { return {}; }
}
function practicePath() {
  const { seen, last } = practiceState(), params = new URLSearchParams();
  if (typeof seen === 'string' && seen) params.set('seen', seen);
  if (typeof last === 'string' && last) params.set('last', last);
  const query = params.toString();
  return query ? '/api/practice?' + query : '/api/practice';
}
function rememberPractice(data) {
  if (!data.date) return; // the fixed fallback round has no date
  try { localStorage.setItem(practiceKey, JSON.stringify({ seen: data.seen || '', last: data.date })); } catch { /* storage full or blocked: repeats are harmless */ }
}

// ---------- review: click through today's round, answers pre-filled ----------
let review = null;
function startReview(saved) {
  review = { data: saved, index: 0 };
  $('#result-panel').classList.add('hidden');
  renderReview();
}
function renderReview() {
  const { data } = review, i = review.index;
  const q = data.questions[i], a = data.answers[i];
  if (view && view.destroy) view.destroy();
  view = null;
  $('#mode-label').textContent = 'REVIEW';
  $('#progress-label').textContent = `QUESTION ${String(i + 1).padStart(2, '0')} OF ${String(data.questions.length).padStart(2, '0')} · YOUR ANSWERS`;
  $('#progress-fill').style.width = `${((i + 1) / data.questions.length) * 100}%`;
  const title = questionHeader(q, i, data.questions.length);
  $('#question-area').innerHTML = title + `<div id="answer-area"></div><div class="hint-row"><span id="hint-text"></span>${i > 0 ? '<button class="hint-button" id="review-back" type="button">← Back</button>' : ''}</div>`;
  const feedback = $('#answer-feedback'); feedback.classList.remove('hidden');
  feedback.innerHTML = answerFeedback(q, a);
  $('#points-note').innerHTML = `Question ${i + 1}: you earned <b>${a.points} of ${a.maxPoints} points</b>`;
  const area = $('#answer-area');
  if (q.type === 'map') {
    const variant = mapVariantForDate(data.date);
    view = mountMap(area, { texture: earthTexture, flatOnly: true, flatVariant: variant, variantLabel: variant.label, initialPin: a.value, readOnly: true });
    view.reveal(a.value, q.answer);
  } else if (i < 2) {
    view = mountChoices(area, defaultChoices(q), { initialValue: a.value, readOnly: true });
  } else {
    view = mountInput(area, q, { initialValue: a.entered ? a.entered.amount : a.value, initialUnit: a.entered ? a.entered.unit : null, readOnly: true, autofocus: false });
  }
  const btn = $('#submit-button');
  btn.textContent = i === data.questions.length - 1 ? 'Back to my score ✓' : 'Next question →';
  btn.onclick = () => {
    if (review.index < review.data.questions.length - 1) { review.index++; renderReview(); }
    else { review = null; loadMode('daily'); }
  };
  if ($('#review-back')) $('#review-back').onclick = () => { review.index--; renderReview(); };
}

// Rapid Today/Practice switching can leave two loads in flight; only the
// latest may render. Each load takes a ticket and drops its result if a
// newer one started while it waited (MB-099).
let loadSeq = 0;

// A failed load (offline, a 503 for an unscheduled day, a 400 for a
// device clock that's off by more than a day) gets a message and a
// Retry instead of a blank question area (MB-099).
function showLoadError(mode, error) {
  if (view && view.destroy) view.destroy();
  view = null;
  $('#answer-feedback').classList.add('hidden');
  $('#mode-label').textContent = mode === 'daily' ? 'DAILY ROUND' : 'PRACTICE';
  $('#progress-label').textContent = 'COULD NOT LOAD';
  $('#progress-fill').style.width = '0%';
  $('#question-area').innerHTML = `<div class="load-error" role="alert" style="padding:30px 0;text-align:center"><div class="question-title">SOMETHING WENT WRONG</div><h2 class="question-prompt" style="margin:16px auto" data-role="load-error-message"></h2><p style="font-size:12px;color:#85897e">${navigator.onLine === false ? 'You appear to be offline. Reconnect and try again.' : 'Check your connection, and that your device\'s date and time are right, then try again.'}</p></div>`;
  $('[data-role="load-error-message"]').textContent = error && error.message ? error.message : 'Something went wrong. Please try again.';
  $('#points-note').innerHTML = mode === 'daily' ? 'Round total: <b>1,000 points</b>' : 'Practice: <b>all for fun</b>';
  $('#submit-button').textContent = 'Try again ↻';
  $('#submit-button').onclick = () => loadMode(mode);
}

async function loadMode(mode) {
  const seq = ++loadSeq;
  state.mode = mode;
  state.entered = [];
  review = null;
  session.reset([]);
  // Drop the previous round's view and button action now, so neither can act
  // while the next one loads (a stale "Try again" would undo this switch).
  if (view && view.destroy) view.destroy();
  view = null;
  $('#submit-button').onclick = null;
  // Clear the old question too: a destroyed map keeps its click listener.
  $('#question-area').innerHTML = '<div class="question-title" style="padding:30px 0;text-align:center">LOADING…</div>';
  $('#answer-feedback').classList.add('hidden');
  $('#result-panel').classList.add('hidden');
  document.querySelectorAll('.nav-link').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  if (mode === 'daily') {
    const today = localDateText();
    const saved = readSavedDaily();
    if (saved?.date === today) {
      // Clear whatever the last screen left behind (a review, or the
      // round just finished): its mounted view, feedback and button.
      review = null;
      if (view && view.destroy) view.destroy();
      view = null;
      $('#answer-feedback').classList.add('hidden');
      $('#mode-label').textContent = 'DAILY ROUND';
      $('#points-note').innerHTML = 'Round total: <b>1,000 points</b>';
      $('#submit-button').textContent = 'Practice round ↗';
      $('#submit-button').onclick = () => loadMode('practice');
      $('#question-area').innerHTML = `<div style="padding:30px 0;text-align:center"><div class="question-title">TODAY'S ROUND IS IN THE BOOKS</div><h2 class="question-prompt" style="margin:16px auto">You scored ${saved.score} out of 1,000.</h2><p style="font-size:12px;color:#85897e">Come back tomorrow for five fresh questions, or head to practice.</p><button class="button button-primary" style="margin:20px auto 0" id="resume-share">Share today's score ↗</button>${saved.answers && saved.questions ? '<button class="button button-outline" style="margin:10px auto 0" id="resume-review">Review my answers ↺</button>' : ''}</div>`;
      $('#resume-share').onclick = (e) => shareScore(saved.score, saved.breakdown, 'daily', e.currentTarget);
      if ($('#resume-review')) $('#resume-review').onclick = () => startReview(saved);
      $('#progress-label').textContent = 'ROUND COMPLETE';
      $('#progress-fill').style.width = '100%';
      return;
    }
  }
  let data;
  try {
    data = await api(mode === 'daily' ? '/api/daily?date=' + localDateText() : practicePath());
    if (!Array.isArray(data.questions) || !data.questions.length) throw new Error('Something went wrong. Please try again.');
  } catch (error) {
    if (seq === loadSeq) showLoadError(mode, error);
    return;
  }
  if (seq !== loadSeq) return; // a newer load started while this one waited
  session.reset(data.questions.map(imperializeQuestion));
  // The round's own date picks its map variant, so a past round keeps its
  // presentation in Practice (null for the fixed fallback round).
  state.date = data.date || null;
  if (mode === 'daily') {
    $('#date-label').textContent = new Date(data.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
  } else {
    rememberPractice(data);
    $('#date-label').textContent = 'NO SCOREBOARD · ALL FOR FUN';
  }
  renderQuestion();
}

// Only the mode buttons switch modes; the Junior and Globe nav links are
// plain anchors and must just navigate (MB-099 — they used to fire
// loadMode(undefined) and a stray /api/practice request on the way out).
document.querySelectorAll('button.nav-link[data-mode]').forEach((b) => b.onclick = () => loadMode(b.dataset.mode));
$('#practice-cta').onclick = () => loadMode('practice');
$('#footer-date').textContent = dateText();
const startMode = new URLSearchParams(location.search).get('mode');
loadMode(startMode === 'practice' ? 'practice' : 'daily');
