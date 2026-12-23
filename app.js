/* ==========================================================
   Find the Imposter — game logic
   Data lives in deck.js (BASE_DECK) and chaos.js (CHAOS_RULES).
   ========================================================== */

const K_CUSTOM   = "fti_custom_deck";
const K_PLAYERS  = "fti_players";
const K_SCORES   = "fti_scores";
const K_SETTINGS = "fti_settings";
const K_ACTIVE   = "fti_active_round";

const $ = id => document.getElementById(id);
const screens = ["setup","rules","reveal","briefing","discussion","vote","verdict","guess","result"];

function readJSON(key, fallback){
  try{
    const raw = localStorage.getItem(key);
    if(raw == null) return fallback;
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  }catch(e){ return fallback; }
}

let customDeck = readJSON(K_CUSTOM, []);
if(!Array.isArray(customDeck)) customDeck = [];
let players = readJSON(K_PLAYERS, []);
if(!Array.isArray(players) || players.length < 1) players = ["Alex","Sam","Jordan","Taylor"];
let scores = readJSON(K_SCORES, {});
if(typeof scores !== "object" || scores === null) scores = {};

const state = {
  screen:"setup",
  round:null,
  revealIndex:0, flipped:false,
  selectedVote:[], voteNobody:false,
  caughtIds:[], uncaughtIds:[], caught:false, allCaught:false,
  verdict:null,          // "caught"|"missed"|"retry"|"fool"|"clear"|"empty", see resolveVote()
  guessPath:null, guessesLeft:1, pathLocked:false, detectivePick:null,
  outcome:null,          // {winner:"imposters"|"crew"|"split"|"fool"|"clear"|"empty", guessCorrect, reason, via}
  points:null,           // {playerName: pointsThisRound}
  timerEndAt:null, timerRemaining:0, timerPaused:false, timerFired:false, timerId:null
};

/* ---------------- helpers ---------------- */

function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}
const escapeAttr = escapeHtml;

/* Fisher-Yates. The old `sort(() => Math.random() - .5)` was biased and made
   the first players in the list more likely to be picked as imposter. */
function shuffle(a){
  const r = [...a];
  for(let i = r.length - 1; i > 0; i--){
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}
function pick(arr){ return arr[Math.floor(Math.random() * arr.length)]; }
function joinNames(names){
  if(names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/* Forgiving comparison for the imposter's guess: ignores case, accents, spaces
   and punctuation, so "spiderman" = "Spider-Man" and "beyonce" = "Beyoncé". */
function normalizeGuess(s){
  return String(s)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")  // strip Latin accents
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");             // drop spaces/punctuation
}
function isCorrectGuess(guess, round){
  const g = normalizeGuess(guess);
  if(!g) return false;
  const accepted = [round.word, ...(Array.isArray(round.aliases) ? round.aliases : [])];
  return accepted.some(name => normalizeGuess(name) === g);
}

function roster(){ return state.round ? state.round.roster : players; }
function fullDeck(){ return [...BASE_DECK, ...customDeck]; }

function toast(msg){
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(window.__toast);
  window.__toast = setTimeout(() => t.classList.remove("show"), 1800);
}

function haptic(pattern){
  try{ if(navigator.vibrate) navigator.vibrate(pattern); }catch(e){}
}
const BUZZ = {
  tap:12, flip:18, hide:[10,55,10], next:10,
  start:[0,28,55,28], reveal:[0,45,70,45,70,95],
  win:[0,22,45,22,45,130], error:[0,55,45,55]
};

function showScreen(id){
  state.screen = id;
  screens.forEach(s => $(s).classList.toggle("active", s === id));
  const inRound = !!state.round && id !== "setup";
  $("endRound").classList.toggle("hide", !inRound);
  $("topBadge").classList.toggle("hide", inRound);   // keeps the topbar on one line
  window.scrollTo({top:0, behavior:"instant"});
  persist();
}

function save(){
  localStorage.setItem(K_PLAYERS, JSON.stringify(players));
  localStorage.setItem(K_SCORES, JSON.stringify(scores));
}

function resetScores(){
  if(!Object.values(scores).some(n => n)){ toast("Scores are already 0."); return; }
  if(!confirm("Reset everyone's score to 0? This can't be undone.")) return;
  scores = {};
  save();
  if(state.screen === "result" && state.outcome){
    state.points = null;   // drop the "(+3)" markers, they'd sit next to a 0
    renderResult();
    persist();
  }
  toast("Scores reset to 0."); haptic(BUZZ.tap);
}

/* ---------------- settings persistence ----------------
   Needed so that a restored round (or "play another round") keeps the
   same rules instead of silently falling back to the defaults. */

const SETTING_IDS = ["imposterCount","imposterMode","difficulty","roundTime"];
const TOGGLE_IDS  = ["chaosMode","chaosRandom","randomStart","revealHint","impostersKnowEachOther"];

function saveSettings(){
  const data = {cats:[...document.querySelectorAll('#categoryOptions input:checked')].map(x => x.value)};
  SETTING_IDS.forEach(id => data[id] = $(id).value);
  TOGGLE_IDS.forEach(id => data[id] = $(id).checked);
  data.chaosRules = tickedChaosIds();
  localStorage.setItem(K_SETTINGS, JSON.stringify(data));
}
function loadSettings(){
  const data = readJSON(K_SETTINGS, null);
  if(!data) return;
  SETTING_IDS.forEach(id => {
    if(typeof data[id] === "string" && [...$(id).options].some(o => o.value === data[id])) $(id).value = data[id];
  });
  TOGGLE_IDS.forEach(id => { if(typeof data[id] === "boolean") $(id).checked = data[id]; });
  if(Array.isArray(data.chaosRules)){
    document.querySelectorAll("#chaosRuleList input").forEach(cb => { cb.checked = data.chaosRules.includes(cb.value); });
  }
  if(Array.isArray(data.cats) && data.cats.length){
    /* A saved "All" also covers categories added since (e.g. new deck or custom ones). */
    const all = data.cats.includes("__all__");
    document.querySelectorAll('#categoryOptions input').forEach(cb => { cb.checked = all || data.cats.includes(cb.value); });
    syncAllCategoryBox();
  }
}

/* ---------------- setup screen ---------------- */

const GRIP = '<svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor" aria-hidden="true">'
  + [3,9,15].map(y => `<circle cx="3" cy="${y}" r="1.6"/><circle cx="9" cy="${y}" r="1.6"/>`).join("") + "</svg>";
function renderPlayers(){
  const list = $("playerList");
  list.innerHTML = "";
  players.forEach((name,i) => {
    const row = document.createElement("div");
    row.className = "player";
    row.dataset.i = i;
    row.innerHTML = `<button class="drag-handle" type="button" aria-label="Move ${escapeAttr(name)}, position ${i+1} of ${players.length}. Drag, or use the arrow keys.">${GRIP}</button><div class="player-index">${i+1}</div><div class="player-name">${escapeHtml(name)}</div><button class="icon-btn" aria-label="Remove ${escapeAttr(name)}" data-remove="${i}">×</button>`;
    list.appendChild(row);
  });
  updateStartAvailability();
  renderChaosSetup();   // role limits depend on the player count
}
$("playerList").addEventListener("click", e => {
  const btn = e.target.closest("[data-remove]");
  if(!btn) return;
  players.splice(Number(btn.dataset.remove), 1);
  save(); renderPlayers(); haptic(BUZZ.tap);
});

/* Reorder players by dragging the handle (touch or mouse), or with the arrow keys on it.
   The dragged row stays in the DOM and its neighbours move around it: re-inserting the
   row itself would cut off the touch events of the finger holding it. */
let drag = null;
const playerRows = () => [...$("playerList").children];

function placeDraggedRow(){
  const { row, x, y, grabX, grabY } = drag;
  const rows = playerRows();
  row.style.transform = "";
  const twoColumns = rows.length > 1 && Math.abs(rows[1].offsetTop - rows[0].offsetTop) < 2;
  const w = row.offsetWidth, h = row.offsetHeight;
  const left = twoColumns ? x - grabX : row.getBoundingClientRect().left;
  const cx = left + w / 2, cy = y - grabY + h / 2;

  const from = rows.indexOf(row);
  let to = from, best = Infinity;
  rows.forEach((r,k) => {
    const b = r.getBoundingClientRect();
    const d = Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy);
    if(d < best){ best = d; to = k; }
  });
  if(to > from) rows.slice(from + 1, to + 1).forEach(r => row.before(r));
  if(to < from) rows.slice(to, from).reverse().forEach(r => row.after(r));
  if(to !== from){
    playerRows().forEach((r,k) => { r.querySelector(".player-index").textContent = k + 1; });
    haptic(BUZZ.tap);
  }
  const slot = row.getBoundingClientRect();
  row.style.transform = `translate(${left - slot.left}px, ${y - grabY - slot.top}px)`;
}
/* Long lists: keep scrolling while the finger rests near the top or bottom edge. */
function dragScroll(){
  if(!drag) return;
  const edge = 80;
  const step = drag.y < edge ? -8 : drag.y > window.innerHeight - edge ? 8 : 0;
  if(step && drag.moved){
    const before = window.scrollY;
    window.scrollBy({top:step, behavior:"instant"});
    if(window.scrollY !== before) placeDraggedRow();
  }
  requestAnimationFrame(dragScroll);
}
function endDrag(keep){
  if(!drag) return;
  const order = playerRows().map(r => players[Number(r.dataset.i)]);
  drag = null;
  document.body.classList.remove("dragging");
  if(keep){ players = order; save(); }
  renderPlayers();
}
$("playerList").addEventListener("pointerdown", e => {
  const handle = e.target.closest(".drag-handle");
  if(!handle || drag || e.button !== 0) return;
  const row = handle.closest(".player"), b = row.getBoundingClientRect();
  drag = { row, id:e.pointerId, x:e.clientX, y:e.clientY, grabX:e.clientX - b.left, grabY:e.clientY - b.top, moved:false };
  row.classList.add("lifted");
  document.body.classList.add("dragging");
  requestAnimationFrame(dragScroll);
});
document.addEventListener("pointermove", e => {
  if(!drag || e.pointerId !== drag.id) return;
  drag.x = e.clientX; drag.y = e.clientY; drag.moved = true;
  placeDraggedRow();
});
document.addEventListener("pointerup", e => { if(drag && e.pointerId === drag.id) endDrag(true); });
document.addEventListener("pointercancel", e => { if(drag && e.pointerId === drag.id) endDrag(false); });
$("playerList").addEventListener("keydown", e => {
  const handle = e.target.closest(".drag-handle");
  if(!handle || drag || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  e.preventDefault();
  const i = Number(handle.closest(".player").dataset.i), j = i + (e.key === "ArrowUp" ? -1 : 1);
  if(j < 0 || j >= players.length) return;
  [players[i], players[j]] = [players[j], players[i]];
  save(); renderPlayers();
  playerRows()[j].querySelector(".drag-handle").focus();
});
function updateStartAvailability(){
  $("startGame").disabled = players.length < 3 || players.length > 20;
}

function syncAllCategoryBox(){
  const wrap = $("categoryOptions");
  const all = wrap.querySelector('input[value="__all__"]');
  const others = [...wrap.querySelectorAll('input:not([value="__all__"])')];
  if(all) all.checked = others.length > 0 && others.every(x => x.checked);
}
function populateCategories(){
  const wrap = $("categoryOptions");
  const cats = [...new Set(fullDeck().map(x => x.category))];
  wrap.innerHTML = "";
  const makeOption = (value,label,checked=false,extraClass="") => {
    const id = "cat_" + value.toLowerCase().replace(/[^a-z0-9]+/g,"_");
    const box = document.createElement("div");
    box.className = `cat-option ${extraClass}`.trim();
    box.innerHTML = `<input type="checkbox" id="${id}" value="${escapeAttr(value)}" ${checked?"checked":""}><label for="${id}">${escapeHtml(label)}</label>`;
    wrap.appendChild(box);
  };
  makeOption("__all__","All",true,"all-option");
  cats.forEach(c => makeOption(c,c,false));
  wrap.querySelectorAll("input").forEach(cb => cb.addEventListener("change", () => {
    if(cb.value === "__all__"){
      const on = cb.checked;
      wrap.querySelectorAll('input:not([value="__all__"])').forEach(x => x.checked = on);
    }else{
      syncAllCategoryBox();
    }
    saveSettings();
  }));
  $("customSummary").textContent = customDeck.length
    ? `${customDeck.length} custom word${customDeck.length===1?"":"s"} saved.`
    : "No custom words yet.";
}
function getSelectedCategories(){
  const checked = [...document.querySelectorAll('#categoryOptions input:checked')].map(x => x.value);
  const all = [...new Set(fullDeck().map(x => x.category))];
  if(checked.includes("__all__")) return all;
  const picked = checked.filter(c => c !== "__all__");
  return picked.length ? picked : all;
}

const MODE_NOTES = {
  classic:"Classic — the imposter is told they are the imposter and gets a one-word hint to bluff with.",
  blank:"Blank — the imposter is told they are the imposter and gets no hint at all. Pure bluffing, much harder.",
  undercover:"Undercover — the imposter is quietly given a different word from the same category and is never told they are the imposter. They only find out at the reveal."
};
function applyModeUI(){
  const mode = $("imposterMode").value;
  $("difficultyWrap").classList.toggle("hide", mode !== "classic");
  $("modeNote").textContent = MODE_NOTES[mode] || "";
  const know = $("impostersKnowEachOther");
  const undercover = mode === "undercover";
  know.disabled = undercover;
  know.closest(".check").style.opacity = undercover ? ".45" : "";
  $("knowEachOtherLabel").textContent = undercover
    ? "Imposters cannot know each other in Undercover — they do not know they are imposters."
    : "Let imposters know who the other imposter(s) are during their private reveal.";
  renderChaosSetup();
}

/* ---------------- chaos rules: setup ----------------
   Rules live in chaos.js. Chaos only runs in Classic mode. "Random pick" draws
   1 to CHAOS_RANDOM_MAX compatible rules per round; otherwise every ticked rule
   plays, so the ticked set itself must be valid. */

const CHAOS_BY_ID = Object.fromEntries(CHAOS_RULES.map(r => [r.id, r]));
const CHAOS_RANDOM_MAX = 3;
const NOBODY_CHANCE = 0.2;      // "Maybe nobody": about 1 round in 5 has no imposter
const MIN_PLAIN_CREW = 2;       // roles may never leave fewer plain crew than this

function chaosClash(a, b){
  const ra = CHAOS_BY_ID[a], rb = CHAOS_BY_ID[b];
  return !!(ra && rb && ((ra.clashes || []).includes(b) || (rb.clashes || []).includes(a)));
}
function tickedChaosIds(){
  return [...document.querySelectorAll("#chaosRuleList input:checked")].map(cb => cb.value);
}
function maxImpostersFor(n){ return Math.max(1, Math.floor(n / 3)); }
/* Largest imposter count the current setting can produce, used for role limits in setup. */
function imposterCeiling(n){
  const v = $("imposterCount").value;
  return v === "random" ? maxImpostersFor(n) : Math.min(Number(v), maxImpostersFor(n));
}
function roleRoom(n, imposters){ return Math.max(0, n - imposters - MIN_PLAIN_CREW); }

function buildChaosRuleList(){
  const wrap = $("chaosRuleList");
  wrap.innerHTML = CHAOS_SIDES.map(side => {
    const rules = CHAOS_RULES.filter(r => r.side === side.id);
    if(!rules.length) return "";
    return `<div class="chaos-group-title">${escapeHtml(side.title)}</div>` + rules.map(r =>
      `<label class="chaos-option" data-rule="${escapeAttr(r.id)}">`
      + `<input type="checkbox" value="${escapeAttr(r.id)}" checked>`
      + `<span><b>${escapeHtml(r.name)}.</b> ${escapeHtml(r.rule)}<span class="chaos-why hide"></span></span>`
      + `</label>`
    ).join("");
  }).join("");
  wrap.querySelectorAll("input").forEach(cb => cb.addEventListener("change", () => {
    saveSettings();
    renderChaosSetup();
  }));
}

/* Problems that make a fixed ("play every ticked rule") set unplayable. */
function chaosSetProblem(ids, n, imposters){
  for(let i = 0; i < ids.length; i++){
    for(let j = i + 1; j < ids.length; j++){
      if(chaosClash(ids[i], ids[j])) return `${CHAOS_BY_ID[ids[i]].name} and ${CHAOS_BY_ID[ids[j]].name} clash. Untick one.`;
    }
  }
  const roles = ids.filter(id => CHAOS_BY_ID[id].role).length;
  const room = roleRoom(n, imposters);
  if(roles > room){
    return room === 0
      ? `The Sympathizer, Fool and Detective need more players. ${n} players leaves no room for them.`
      : `Too many roles for ${n} players: only ${room} of Sympathizer, Fool and Detective fit${$("imposterCount").value === "random" ? " (counting the most imposters Random can pick)" : ""}.`;
  }
  return null;
}

function renderChaosSetup(){
  const classic = $("imposterMode").value === "classic";
  const box = $("chaosMode");
  box.disabled = !classic;
  box.closest(".check").style.opacity = classic ? "" : ".45";
  $("chaosLabel").innerHTML = classic
    ? "<b>Chaos mode.</b> Adds twist rules to each round. Some help the imposter, some help the crew."
    : "<b>Chaos mode</b> only works in Classic.";
  const open = classic && box.checked;
  $("chaosSetup").classList.toggle("hide", !open);
  if(!open) return;

  const random = $("chaosRandom").checked;
  const ticked = tickedChaosIds();
  const n = players.length;
  const imposters = imposterCeiling(n);
  const room = roleRoom(n, imposters);
  const tickedRoles = ticked.filter(id => CHAOS_BY_ID[id].role).length;

  /* In "every ticked rule" mode, block ticking anything that would make the set invalid. */
  document.querySelectorAll("#chaosRuleList .chaos-option").forEach(row => {
    const cb = row.querySelector("input");
    const rule = CHAOS_BY_ID[cb.value];
    let why = "";
    if(!random && !cb.checked){
      const clash = ticked.find(t => chaosClash(cb.value, t));
      if(clash) why = `Clashes with ${CHAOS_BY_ID[clash].name}.`;
      else if(rule.role && tickedRoles + 1 > room) why = room === 0 ? "Needs more players." : "No room for another role with this many players.";
    }
    cb.disabled = !!why;
    row.classList.toggle("blocked", !!why);
    const whyEl = row.querySelector(".chaos-why");
    whyEl.textContent = why;
    whyEl.classList.toggle("hide", !why);
  });

  let note = "", error = false;
  if(!ticked.length){
    note = "Tick at least one rule, or turn chaos mode off."; error = true;
  }else if(!random){
    const problem = chaosSetProblem(ticked, n, imposters);
    if(problem){ note = problem; error = true; }
    else if(tickedRoles && n - imposters - tickedRoles === MIN_PLAIN_CREW){
      note = `Tight fit: with these roles only ${MIN_PLAIN_CREW} players are plain crew.`;
    }
  }else if(ticked.every(id => CHAOS_BY_ID[id].role) && room === 0){
    note = `None of the ticked rules fit ${n} players. Tick a rule that is not a role.`; error = true;
  }else if(tickedRoles > room){
    note = room === 0
      ? "Sympathizer, Fool and Detective are skipped: they need more players."
      : `With ${n} players, at most ${room} role${room === 1 ? "" : "s"} can be drawn in a round.`;
  }
  $("chaosNote").textContent = note;
  $("chaosNote").classList.toggle("hide", !note);
  $("chaosNote").classList.toggle("error", error);
}

/* Pick the rules for a new round. Returns {ids} or {error}. */
function chooseChaosRules(n, imposters){
  const ticked = tickedChaosIds();
  if(!ticked.length) return {error:"Tick at least one chaos rule, or turn chaos mode off."};
  if(!$("chaosRandom").checked){
    const problem = chaosSetProblem(ticked, n, imposterCeiling(n));
    return problem ? {error:problem} : {ids:ticked};
  }
  const room = roleRoom(n, imposters);
  const target = 1 + Math.floor(Math.random() * CHAOS_RANDOM_MAX);
  const ids = [];
  let roles = 0;
  for(const id of shuffle(ticked)){
    if(ids.length >= target) break;
    const rule = CHAOS_BY_ID[id];
    if(ids.some(other => chaosClash(id, other))) continue;
    if(rule.role && roles >= room) continue;
    ids.push(id);
    if(rule.role) roles++;
  }
  if(!ids.length) return {error:`None of the ticked chaos rules fit ${n} players.`};
  const order = CHAOS_RULES.map(r => r.id);
  return {ids: ids.sort((a, b) => order.indexOf(a) - order.indexOf(b))};
}

/* ---------------- chaos rules: in a round ---------------- */

function activeChaos(){
  const ids = state.round && Array.isArray(state.round.chaos) ? state.round.chaos : [];
  return ids.filter(id => CHAOS_BY_ID[id]);
}
function hasChaos(id){ return activeChaos().includes(id); }
function firstLetterOf(word){ return ([...String(word).trim()][0] || "").toUpperCase(); }
function imposterNames(){ return [...state.round.imposterIds].map(i => roster()[i]); }
function judgeName(){ return state.round.judge != null ? roster()[state.round.judge] : null; }
function guessWordAllowed(){ return !hasChaos("noLastGuess"); }
function detectiveNamingAllowed(){ return hasChaos("detective") && state.round.roles.detective != null; }

/* ---------------- round setup ---------------- */

function pickRoundWord(categories){
  const deck = fullDeck().filter(x => categories.includes(x.category));
  return deck.length ? pick(deck) : null;
}
/* Undercover decoy: a different word from the same category, so the imposter's
   card is indistinguishable from a real one. */
function pickDecoy(entry){
  const same = fullDeck().filter(x => x.category === entry.category && x.word.toLowerCase() !== entry.word.toLowerCase());
  if(same.length) return pick(same).word;
  const any = fullDeck().filter(x => x.word.toLowerCase() !== entry.word.toLowerCase());
  return any.length ? pick(any).word : null;
}
function randomImposters(count, size){
  return new Set(shuffle([...Array(size).keys()]).slice(0, count));
}

function startGame(){
  if(players.length < 3){ toast("Add at least 3 players."); return; }
  const selectedCategories = getSelectedCategories();
  const entry = pickRoundWord(selectedCategories);
  if(!entry){ toast("No words in the selected categories."); return; }

  const mode = $("imposterMode").value;
  const roundRoster = [...players];
  const n = roundRoster.length;
  const maxImposters = maxImpostersFor(n);
  const countSetting = $("imposterCount").value;
  const requested = countSetting === "random"
    ? Math.floor(Math.random() * maxImposters) + 1
    : Math.min(Number(countSetting), maxImposters);

  let chaos = [];
  if(mode === "classic" && $("chaosMode").checked){
    const picked = chooseChaosRules(n, requested);
    if(picked.error){ toast(picked.error); haptic(BUZZ.error); return; }
    chaos = picked.ids;
  }
  const rule = id => chaos.includes(id);

  let decoy = null;
  if(mode === "undercover"){
    decoy = pickDecoy(entry);
    if(!decoy){ toast("Undercover needs at least two words available."); return; }
  }

  /* "Maybe nobody": sometimes there is no imposter at all. The vote still asks for
     the usual count (plus a "No one" option), so the screen gives nothing away. */
  const noImposter = rule("maybeNobody") && Math.random() < NOBODY_CHANCE;
  const imposterIds = noImposter ? new Set() : randomImposters(requested, n);

  /* Secret roles go to distinct crew members. Detective and Sympathizer only make
     sense when there is an imposter to expose or protect, so rounds with no imposter skip
     them; the roles are secret, so nobody can tell they are missing. */
  const crewPool = shuffle([...Array(n).keys()].filter(i => !imposterIds.has(i)));
  const roles = {sympathizer:null, fool:null, detective:null};
  Object.keys(roles).forEach(role => {
    if(!rule(role)) return;
    if(noImposter && role !== "fool") return;
    roles[role] = crewPool.pop() ?? null;
  });
  /* The judge is anyone without a role, so possibly an imposter. */
  const roleHolders = Object.values(roles).filter(i => i != null);
  const judge = rule("judge")
    ? pick([...Array(n).keys()].filter(i => !roleHolders.includes(i)))
    : null;

  state.round = {
    roster: roundRoster,
    categories: selectedCategories,
    category: entry.category,
    word: entry.word,
    aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
    mode,
    hint: mode === "classic" ? (entry.hints[$("difficulty").value] || entry.hints.medium) : null,
    decoy,
    imposterIds,
    voteSize: requested,              // how many players the vote asks for
    randomImposters: countSetting === "random",
    impostersKnowEachOther: mode !== "undercover" && $("impostersKnowEachOther").checked,
    revealGivenInfo: $("revealHint").checked,
    startingIndex: $("randomStart").checked ? Math.floor(Math.random() * n) : 0,
    discussionTime: Number($("roundTime").value),
    chaos,                            // active chaos rule ids
    roles,                            // roster index per secret role, or null
    judge,                            // roster index, or null
    votes: [],                        // each locked vote: list of ids ([] = "No one")
    cleared: []                       // shown innocent by a missed first vote
  };

  roundRoster.forEach(p => { if(scores[p] == null) scores[p] = 0; });

  state.revealIndex = 0; state.flipped = false; state.selectedVote = []; state.voteNobody = false;
  state.caughtIds = []; state.uncaughtIds = []; state.caught = false; state.allCaught = false;
  state.verdict = null; state.guessPath = null; state.guessesLeft = 1; state.pathLocked = false; state.detectivePick = null;
  state.outcome = null; state.points = null;
  stopTimer(); state.timerEndAt = null; state.timerRemaining = 0; state.timerPaused = false; state.timerFired = false;

  save(); saveSettings(); sound("start"); haptic(BUZZ.start);
  if(activeChaos().length){ renderRules(); showScreen("rules"); }
  else startReveal();
}

/* ---------------- chaos rules (shown once, before the cards go around) ---------------- */

function chaosRuleText(id){
  const judge = judgeName();
  if(id === "judge" && judge){
    return `${judge} is the judge. No open discussion: after the clues, only ${judge} may ask questions, then decides the vote alone. A right call earns a crew judge +2, a wrong one costs them a point.`;
  }
  return CHAOS_BY_ID[id].rule;
}
function renderRules(){
  const ids = activeChaos();
  $("rulesTitle").textContent = ids.length > 1 ? `${ids.length} rules this round.` : "One rule this round.";
  $("rulesList").innerHTML = ids.map(id =>
    `<div class="chaos-item"><div class="chaos-name">${escapeHtml(CHAOS_BY_ID[id].name)}</div>`
    + `<div class="chaos-rule">${escapeHtml(chaosRuleText(id))}</div></div>`
  ).join("");
}
function startReveal(){
  prepareReveal();
  showScreen("reveal");
}

/* ---------------- reveal ---------------- */

function prepareReveal(){
  const list = roster();
  const i = state.revealIndex;
  const name = list[i];
  const isImposter = state.round.imposterIds.has(i);
  const mode = state.round.mode;

  $("revealSub").textContent = `Player ${i+1} of ${list.length} — hand the phone to ${name}.`;
  $("backPlayer").textContent = name.toUpperCase();

  /* Every card has the same shape: a role, then a word (or a hint). Reading one
     takes about as long whoever holds it, so reading time gives nothing away. */
  const roles = state.round.roles;
  const extras = [];
  let role = "Crewmate", label = "Word", main = state.round.word;

  if(isImposter && mode === "undercover"){
    /* Looks exactly like a normal card. That is the whole point. */
    main = state.round.decoy;
  }else if(isImposter){
    role = "Imposter";
    label = "Hint";
    main = mode === "blank" ? "None" : state.round.hint;
    const partners = [...state.round.imposterIds].filter(id => id !== i).map(id => list[id]);
    if(state.round.impostersKnowEachOther && partners.length) extras.push(`Partner${partners.length>1?"s":""}: ${joinNames(partners)}`);
    if(mode === "classic" && hasChaos("firstLetter")) extras.push(`First letter: ${firstLetterOf(state.round.word)}`);
  }else if(i === roles.fool){
    role = "Fool";
  }else if(i === roles.sympathizer){
    role = "Sympathizer";   // deliberately not told who the imposter is
  }else if(i === roles.detective){
    role = "Detective";
    const imps = imposterNames();
    extras.push(`Imposter${imps.length>1?"s":""}: ${joinNames(imps)}`);
  }

  $("frontRole").textContent = role;
  $("frontLabel").textContent = label;
  $("frontSecret").textContent = main;
  $("frontExtra").textContent = extras.join("\n");
  $("frontExtra").classList.toggle("hide", !extras.length);

  $("secretCard").classList.remove("flipped");
  state.flipped = false;
  $("flipDot").classList.remove("on");
  $("flipLabel").textContent = "Not viewed yet";
  $("revealDone").disabled = true;
  $("revealDone").classList.remove("hide");
  $("revealDone").textContent = "Reveal my card";
  $("nextPlayer").classList.add("hide");
  $("passNote").classList.add("hide");
  $("revealProgress").style.width = `${(i / list.length) * 100}%`;
  persist();
}
/* Shrink the role and word until they fit the card, instead of breaking mid-word. */
function fitCard(){
  const face = $("frontSecret").parentElement;
  const shrink = (el, tooBig) => {
    let size = parseFloat(getComputedStyle(el).fontSize);
    while(size > 14 && tooBig()){ size -= 1; el.style.fontSize = `${size}px`; }
  };
  const els = [$("frontRole"), $("frontSecret")];   // role is the big line, the word the small one
  els.forEach(el => { el.style.fontSize = ""; });
  els.forEach(el => shrink(el, () => el.scrollWidth > el.clientWidth + 1));
  shrink($("frontRole"), () => face.scrollHeight > face.clientHeight + 1);
}
function flipCard(){
  if(state.flipped) return;
  fitCard();
  state.flipped = true;
  $("secretCard").classList.add("flipped");
  $("flipDot").classList.add("on");
  $("flipLabel").textContent = "Viewed — tap again to hide";
  $("revealDone").disabled = false;
  $("revealDone").textContent = "Hide my card";
  sound("flip"); haptic(BUZZ.flip);
}
function hideCard(){
  if(!state.flipped) return;
  state.flipped = false;
  $("secretCard").classList.remove("flipped");
  $("flipLabel").textContent = "Viewed and hidden";
  $("passNote").classList.remove("hide");
  $("revealDone").classList.add("hide");
  $("nextPlayer").classList.remove("hide");
  sound("pass"); haptic(BUZZ.hide);
}

/* ---------------- briefing ---------------- */

function renderBriefing(){
  $("startingPlayer").textContent = roster()[state.round.startingIndex];
}
function startBriefing(){
  renderBriefing();
  sound("start"); haptic(BUZZ.start);
  showScreen("briefing");
}

/* ---------------- discussion + timer ----------------
   Driven by a wall-clock deadline rather than a per-second counter, so
   locking the phone, backgrounding the tab or reloading no longer drifts. */

function timerSecondsLeft(){
  if(!state.round || state.round.discussionTime <= 0) return -1;
  if(state.timerPaused || state.timerEndAt == null) return Math.max(0, Math.round(state.timerRemaining));
  return Math.max(0, Math.round((state.timerEndAt - Date.now()) / 1000));
}
function renderTimer(){
  const left = timerSecondsLeft();
  $("timer").textContent = left < 0
    ? "∞"
    : `${String(Math.floor(left/60)).padStart(2,"0")}:${String(left%60).padStart(2,"0")}`;
  $("pauseTimer").textContent = state.timerPaused ? "Resume" : "Pause";
}
function stopTimer(){
  clearInterval(state.timerId);
  state.timerId = null;
}
function runTimer(){
  stopTimer();
  if(!state.round || state.round.discussionTime <= 0) return;
  state.timerId = setInterval(() => {
    renderTimer();
    if(!state.timerPaused && !state.timerFired && timerSecondsLeft() <= 0){
      state.timerFired = true;
      stopTimer();
      sound("reveal"); haptic(BUZZ.reveal);
      toast("Time. Vote now.");
      persist();
    }
  }, 250);
}
function startTimerFresh(){
  const secs = state.round.discussionTime;
  state.timerPaused = false;
  state.timerFired = secs <= 0;
  state.timerRemaining = secs;
  state.timerEndAt = secs > 0 ? Date.now() + secs * 1000 : null;
}
function renderDiscussion(){
  const list = roster();
  $("clueTurnName").textContent = list[state.round.startingIndex];
  $("turnCounter").textContent = `Start: ${state.round.startingIndex + 1} / ${list.length}`;
  const judge = judgeName();
  $("discussionSub").textContent = judge
    ? `One word per player. Then no open discussion: only ${judge}, the judge, asks questions.`
    : "One word per player. Keep clues useful, but do not say the secret word.";
  $("finishDiscussion").textContent = judge ? "Judge decides" : "Go to vote";
  renderTimer();
}

/* ---------------- vote ---------------- */

function voteRequirementText(){
  const r = state.round;
  const count = r.randomImposters
    ? "Random imposter count: select every player you suspect."
    : `Select exactly ${r.voteSize} player${r.voteSize>1?"s":""}.`;
  const nobody = hasChaos("maybeNobody") ? " Or pick No one if you think there is no imposter." : "";
  return count + nobody;
}
/* A vote button that cannot be picked: shown innocent by the first vote, or the judge themselves. */
function voteBlockedLabel(i){
  if(state.round.cleared.includes(i)) return "Shown innocent";
  if(i === state.round.judge) return "Judge";
  return "";
}
function voteReady(){
  if(state.voteNobody) return true;
  return state.round.randomImposters
    ? state.selectedVote.length >= 1
    : state.selectedVote.length === state.round.voteSize;
}
function syncVoteUI(){
  const grid = $("voteGrid");
  grid.querySelectorAll(".vote-btn").forEach(btn => {
    if(btn.dataset.id === "none"){
      btn.classList.toggle("selected", state.voteNobody);
      btn.querySelector("small").textContent = state.voteNobody ? "Selected · no imposter this round" : "No imposter this round";
      return;
    }
    const id = Number(btn.dataset.id);
    const blocked = voteBlockedLabel(id);
    const selected = state.selectedVote.includes(id);
    btn.classList.toggle("selected", selected);
    btn.querySelector("small").textContent = blocked || `${selected ? "Selected · " : ""}Player ${id + 1}`;
  });
  $("lockVote").disabled = !voteReady();
}
function buildVote(){
  const r = state.round;
  const second = r.votes.length >= 1;
  const judge = judgeName();
  $("voteKicker").textContent = second ? "Second vote" : "Vote";
  $("voteSub").textContent = judge
    ? `${judge} is the judge and decides alone. Pick, then lock the vote.`
    : second
      ? "One more try. The players shown innocent are out of the running."
      : "Discuss first. Select everyone the group believes is an imposter, then lock the final vote.";

  const panel = $("voteGrid").parentElement;
  panel.querySelectorAll(".vote-selection-note").forEach(n => n.remove());
  const note = document.createElement("div");
  note.className = "vote-selection-note";
  note.textContent = voteRequirementText();
  panel.insertBefore(note, $("voteGrid"));

  const grid = $("voteGrid");
  grid.innerHTML = "";
  grid.classList.add("multi");
  roster().forEach((name,i) => {
    const b = document.createElement("button");
    b.className = "vote-btn";
    b.type = "button";
    b.dataset.id = i;
    b.disabled = !!voteBlockedLabel(i);
    b.innerHTML = `${escapeHtml(name)}<small>Player ${i+1}</small>`;
    grid.appendChild(b);
  });
  if(hasChaos("maybeNobody")){
    const b = document.createElement("button");
    b.className = "vote-btn nobody";
    b.type = "button";
    b.dataset.id = "none";
    b.innerHTML = `No one<small>No imposter this round</small>`;
    grid.appendChild(b);
  }
  syncVoteUI();
}
$("voteGrid").addEventListener("click", e => {
  const btn = e.target.closest(".vote-btn");
  if(!btn || btn.disabled || !state.round) return;
  if(btn.dataset.id === "none"){
    state.voteNobody = !state.voteNobody;
    if(state.voteNobody) state.selectedVote = [];
  }else{
    const id = Number(btn.dataset.id);
    const idx = state.selectedVote.indexOf(id);
    state.voteNobody = false;
    if(idx >= 0){
      state.selectedVote.splice(idx, 1);
    }else{
      if(!state.round.randomImposters && state.selectedVote.length >= state.round.voteSize){
        toast(`Select exactly ${state.round.voteSize}.`);
        haptic(BUZZ.error);
        return;
      }
      state.selectedVote.push(id);
    }
  }
  haptic(BUZZ.tap);
  syncVoteUI();
  persist();
});

/* Turn the locked vote into a verdict:
   fool   the Fool was voted out: the Fool wins, round over
   caught at least one imposter was picked
   retry  a miss, and "Second vote" still has its extra vote
   clear  "No one" picked, and there really was no imposter
   empty  no imposter, but the group accused someone (and has no vote left)
   missed the imposter(s) got away */
function resolveVote(){
  const r = state.round;
  const picked = state.voteNobody ? [] : [...state.selectedVote];
  r.votes.push(picked);
  state.selectedVote = []; state.voteNobody = false;

  state.caughtIds = picked.filter(i => r.imposterIds.has(i));
  state.uncaughtIds = [...r.imposterIds].filter(i => !picked.includes(i));
  state.caught = state.caughtIds.length > 0;
  state.allCaught = state.caught && state.uncaughtIds.length === 0;

  const noImposter = r.imposterIds.size === 0;
  if(r.roles.fool != null && picked.includes(r.roles.fool)) state.verdict = "fool";
  else if(state.caught) state.verdict = "caught";
  else if(noImposter && !picked.length) state.verdict = "clear";
  else if(hasChaos("secondVote") && r.votes.length === 1){
    state.verdict = "retry";
    r.cleared = [...picked];
  }
  else state.verdict = noImposter ? "empty" : "missed";
}

/* ---------------- verdict ---------------- */

/* What a caught imposter may still try, per the active chaos rules. */
function lastChanceText(subject){
  const word = guessWordAllowed(), det = detectiveNamingAllowed();
  const tries = hasChaos("twoGuesses") ? "two tries at the secret word" : "one guess at the secret word";
  if(word && det) return `${subject} get one way out: ${tries}, or naming the detective.`;
  if(word) return `${subject} get ${tries}.`;
  if(det) return `${subject} get one way out: naming the detective.`;
  return "No last guess this round.";
}
function setVerdictRole(kind, main, color, detail){
  $("verdictRole").className = `role ${kind}`;
  $("verdictRole").innerHTML = `<div class="role-name">Vote result</div>`
    + `<div class="role-main" style="color:${color}">${escapeHtml(main)}</div>`
    + `<div class="small" style="margin-top:6px">${escapeHtml(detail)}</div>`;
}
function renderVerdict(){
  const r = state.round;
  const list = roster();
  const names = ids => joinNames(ids.map(i => list[i]));
  const lastVote = r.votes[r.votes.length - 1] || [];
  const v = state.verdict;
  /* When "Maybe nobody" is on, a miss must not reveal whether an imposter existed. */
  const hideWhoWasThere = hasChaos("maybeNobody");
  let icon, title, text, button;

  if(v === "fool"){
    icon = "🃏";
    title = `${list[r.roles.fool]} was the Fool.`;
    text = "The group voted out the Fool, so the Fool wins the round.";
    setVerdictRole("imposter", "Fooled", "var(--warn)", `Voted out: ${names(lastVote)}`);
    button = "See the result";
  }else if(v === "caught"){
    const caughtNames = state.caughtIds.map(i => list[i]);
    const uncaughtNames = state.uncaughtIds.map(i => list[i]);
    icon = "✓";
    title = `${joinNames(caughtNames)} ${caughtNames.length>1?"were":"was"} caught.`;
    text = state.allCaught
      ? `Every imposter was found. ${lastChanceText("They")}`
      : `${joinNames(uncaughtNames)} ${uncaughtNames.length>1?"are":"is"} still hidden. ${lastChanceText("The caught imposter(s)")}`;
    setVerdictRole("civilian", "Caught", "var(--good)", caughtNames.join(", "));
    button = guessWordAllowed() || detectiveNamingAllowed()
      ? "Give the caught imposter(s) their last chance"
      : "See the result";
  }else if(v === "retry"){
    icon = "✕";
    const who = r.judge != null ? "The judge gets" : "The group gets";
    if(lastVote.length){
      title = `${names(lastVote)} ${lastVote.length>1?"were":"was"} innocent.`;
      text = `Second vote: ${who.toLowerCase()} one more try.`;
      setVerdictRole("imposter", "Missed", "var(--danger)", `Shown innocent: ${names(lastVote)}`);
    }else{
      title = "Wrong call.";
      text = `Someone is hiding. Second vote: ${who.toLowerCase()} one more try.`;
      setVerdictRole("imposter", "Missed", "var(--danger)", "No one was accused.");
    }
    button = "Vote again";
  }else if(!lastVote.length){
    /* "No one" was the final pick: right ("clear") or wrong ("missed"). Keep the suspense. */
    icon = "?";
    title = "The group says: no imposter.";
    text = "Was anyone hiding?";
    setVerdictRole("civilian", "No one", "var(--text)", "Nobody was accused.");
    button = "Reveal the result";
  }else{
    // "missed" or "empty": everyone picked was innocent
    icon = "✕";
    title = "No imposter was caught.";
    text = hideWhoWasThere
      ? "Every selected player was innocent."
      : "Every selected player was innocent. The imposter side wins immediately.";
    setVerdictRole("imposter", "Missed", "var(--danger)", "None of the selected players was an imposter.");
    button = hideWhoWasThere ? "Reveal the result" : "Reveal the imposter(s)";
  }

  $("verdictIcon").textContent = icon;
  $("verdictTitle").textContent = title;
  $("verdictText").textContent = text;
  $("revealSolution").textContent = button;
}

/* ---------------- guess ---------------- */

/* A caught imposter steals the round EITHER by guessing the word OR by naming the
   detective, never both. They may switch paths until they commit; a wrong first
   guess under "Two guesses" commits them to the word. */
function startLastChance(){
  state.guessPath = guessWordAllowed() ? "word" : "detective";
  state.guessesLeft = hasChaos("twoGuesses") ? 2 : 1;
  state.pathLocked = false;
  state.detectivePick = null;
  $("guessInput").value = "";
}
function renderGuess(){
  const r = state.round;
  const many = state.caughtIds.length > 1;
  const canWord = guessWordAllowed(), canDet = detectiveNamingAllowed();
  if(state.guessPath === "word" && !canWord) state.guessPath = "detective";
  if(state.guessPath === "detective" && !canDet) state.guessPath = "word";
  if(!state.guessPath) state.guessPath = canWord ? "word" : "detective";
  const onWord = state.guessPath === "word";

  const choosing = canWord && canDet && !state.pathLocked;
  $("guessChoice").classList.toggle("hide", !choosing);
  $("choosePathWord").className = `btn ${onWord ? "primary" : "secondary"}`;
  $("choosePathDetective").className = `btn ${onWord ? "secondary" : "primary"}`;
  $("guessWordPanel").classList.toggle("hide", !onWord);
  $("guessDetectivePanel").classList.toggle("hide", onWord);

  $("guessTitle").textContent = onWord ? "Imposter, guess the word." : "Imposter, name the detective.";
  if(choosing){
    $("guessSub").textContent = "You were caught. Steal the round one way: guess the secret word, or name the detective. Only one of them.";
  }else if(onWord){
    $("guessSub").textContent = r.mode === "undercover"
      ? "You had a different word the whole time. Guess what everyone else had — get it right and you steal the round."
      : "You were caught. One correct guess steals the round.";
  }else{
    $("guessSub").textContent = "You were caught. Name the detective to steal the round. One try.";
  }

  $("guessInput").placeholder = `${many ? "Caught imposters" : "Caught imposter"}: guess the secret word`;
  const showTries = hasChaos("twoGuesses");
  $("guessTries").textContent = `${state.guessesLeft} ${state.guessesLeft === 1 ? "try" : "tries"} left`;
  $("guessTries").classList.toggle("hide", !showTries);

  /* Detective candidates: everyone except the caught imposters and the judge
     (the judge is never the detective). Uncaught imposters stay in the list so
     it does not expose them. */
  const list = roster();
  $("detectiveGrid").innerHTML = list.map((name,i) => {
    if(state.caughtIds.includes(i) || i === r.judge) return "";
    const sel = state.detectivePick === i;
    return `<button class="vote-btn${sel ? " selected" : ""}" type="button" data-id="${i}">${escapeHtml(name)}<small>${sel ? "Selected · " : ""}Player ${i+1}</small></button>`;
  }).join("");
  $("submitDetective").disabled = state.detectivePick == null;
}
function choosePath(path){
  if(state.pathLocked || state.guessPath === path) return;
  state.guessPath = path;
  haptic(BUZZ.tap);
  renderGuess();
  persist();
}

/* ---------------- result ---------------- */

/* Three-way outcome. The old version called any wrong guess "the imposter side
   loses" even when an uncaught imposter was still scoring, which contradicted
   the scoreboard right below it. */
/* reason: "missed" | "caught" | "fool" | "clear" | "empty" (see resolveVote). */
function computeOutcome(guessCorrect, reason){
  if(reason === "fool" || reason === "clear" || reason === "empty") return reason;
  if(reason === "missed" || guessCorrect) return "imposters";
  return state.uncaughtIds.length === 0 ? "crew" : "split";
}
const POINTS = {
  crew:1, imposter:3, sympathizer:4, fool:5,
  detective:2, detectiveNamed:-1,
  judgeRight:2, judgeWrong:-1
};
/* The Sympathizer wins only if no imposter was caught at all (a caught imposter who
   steals the round does not count) and no vote accused the Sympathizer. */
function sympathizerWon(winner){
  const { roles, votes } = state.round;
  return roles.sympathizer != null && winner === "imposters" && !state.caughtIds.length
    && !votes.some(v => v.includes(roles.sympathizer));
}
/* How the final decision turned out for a crew judge. An imposter judge scores as an
   imposter instead: a "wrong" call is what they want. */
function judgePoints(winner){
  if(["crew","split","clear"].includes(winner)) return POINTS.judgeRight;
  if(winner === "imposters" && state.caughtIds.length) return 0;   // right call, stolen by the last chance
  return POINTS.judgeWrong;
}
/* Imposter win pays each imposter, crew win pays each crew member, split pays the crew
   and the imposters who got away. A voted-out Fool is the only winner of the round.
   A correct "No one" pays everyone but the Fool. Scores may go negative. */
function awardPoints(winner){
  const list = roster();
  const roles = state.round.roles;
  const points = {};
  const add = (name, n) => {
    scores[name] = (scores[name] || 0) + n;
    points[name] = (points[name] || 0) + n;
  };
  list.forEach((name,i) => {
    const isImposter = state.round.imposterIds.has(i);
    const crewScores = winner === "crew" || winner === "split" || winner === "clear";
    if(isImposter){
      if(winner === "imposters" || (winner === "split" && state.uncaughtIds.includes(i))) add(name, POINTS.imposter);
    }else if(i === roles.fool){
      if(winner === "fool") add(name, POINTS.fool);
    }else if(i === roles.sympathizer){
      if(sympathizerWon(winner)) add(name, POINTS.sympathizer);
    }else if(i === state.round.judge){
      add(name, judgePoints(winner));
    }else if(i === roles.detective){
      if(crewScores) add(name, POINTS.detective);
      else if(state.outcome.via === "detective" && state.outcome.guessCorrect) add(name, POINTS.detectiveNamed);
    }else if(crewScores){
      add(name, POINTS.crew);
    }
  });
  return points;
}

const RESULT_COPY = {
  imposters:{ icon:"🕵️", kicker:"Imposters win", title:"The imposter side takes it." },
  crew:     { icon:"✓",  kicker:"Crew wins",     title:"The crew takes it." },
  split:    { icon:"⚖️", kicker:"Split round",   title:"Nobody takes it cleanly." },
  fool:     { icon:"🃏", kicker:"Fool wins",     title:"The Fool fooled everyone." },
  clear:    { icon:"✓",  kicker:"Crew wins",     title:"There was no imposter." },
  empty:    { icon:"✕",  kicker:"No winner",     title:"There was no imposter." }
};
function resultBody(){
  const list = roster();
  const r = state.round;
  const { winner, guessCorrect, reason, via } = state.outcome;
  const uncaught = state.uncaughtIds.map(i => list[i]);
  const caught = state.caughtIds.map(i => list[i]);
  const lastVote = (r.votes || [])[(r.votes || []).length - 1] || [];
  const failed = via === "detective" ? "named the wrong detective"
    : guessWordAllowed() ? "the guess was wrong"
    : "there was no last guess";
  if(winner === "fool"){
    return `${list[r.roles.fool]} was the Fool and got voted out. Only the Fool wins this round.`;
  }
  if(winner === "clear"){
    return `There was no imposter this round, and the group called it. Everyone scores${r.roles.fool != null ? " except the Fool" : ""}.`;
  }
  if(winner === "empty"){
    return "There was no imposter this round, but the group accused an innocent player. Nobody scores.";
  }
  if(winner === "imposters"){
    if(guessCorrect && via === "detective"){
      return `Caught — but the imposter named the detective, ${list[r.roles.detective]}. Every imposter takes the round.`;
    }
    if(guessCorrect) return "Caught — but the secret word was guessed correctly. Every imposter takes the round.";
    return reason === "missed" && !lastVote.length
      ? "The group said there was no imposter, but there was. Every imposter takes the round."
      : "The group only picked innocent players, so every imposter takes the round.";
  }
  if(winner === "crew"){
    return reason === "caught"
      ? `Every imposter was caught and ${failed}. Clean win for the crew.`
      : "The crew takes the round.";
  }
  return `The crew caught ${caught.join(", ")} and ${failed}, but ${uncaught.join(", ")} `
       + `${uncaught.length>1?"were":"was"} never found. The crew scores, and so ${uncaught.length>1?"do":"does"} `
       + `${uncaught.length>1?"the imposters who got away":"the imposter who got away"}.`;
}
/* One sentence per role whose score needs explaining. */
function roleOutcomes(){
  const list = roster();
  const { roles, judge, votes, imposterIds } = state.round;
  const { winner, guessCorrect, via } = state.outcome;
  const out = [];
  if(roles.sympathizer != null && winner === "imposters"){
    const name = list[roles.sympathizer];
    if(sympathizerWon(winner)) out.push(`${name}, the Sympathizer, wins too.`);
    else if(state.caughtIds.length) out.push(`${name}, the Sympathizer, gets nothing because an imposter was caught.`);
    else if(votes.some(v => v.includes(roles.sympathizer))) out.push(`${name}, the Sympathizer, was voted out and gets nothing.`);
  }
  if(roles.detective != null && via === "detective" && guessCorrect) out.push(`${list[roles.detective]} loses a point for being named.`);
  if(judge != null && !imposterIds.has(judge)){
    const p = judgePoints(winner);
    if(p > 0) out.push(`${list[judge]} gets +${p} for the right call as judge.`);
    if(p < 0) out.push(`${list[judge]} loses a point for the wrong call as judge.`);
  }
  return out.join(" ");
}
const signed = n => n > 0 ? `+${n}` : `−${Math.abs(n)}`;
const scoreText = n => n < 0 ? signed(n) : String(n || 0);
function renderResult(){
  const list = roster();
  const r = state.round;
  const { winner } = state.outcome;
  const copy = RESULT_COPY[winner] || RESULT_COPY.crew;

  $("resultIcon").textContent = copy.icon;
  $("resultKicker").textContent = copy.kicker;
  $("resultTitle").textContent = copy.title;
  $("resultText").textContent = [resultBody(), roleOutcomes()].filter(Boolean).join(" ");
  $("resultWord").textContent = r.word;
  $("resultImposter").textContent = r.imposterIds.size
    ? [...r.imposterIds].map(i => list[i]).join(", ")
    : "Nobody";

  $("resultImposterLabel").textContent = r.imposterIds.size > 1 ? "Imposters" : "Imposter";

  const details = [];
  if(r.revealGivenInfo && r.imposterIds.size){
    if(r.mode === "undercover") details.push(["Decoy word given", r.decoy]);
    else details.push(["Hint given", r.mode === "classic" ? r.hint : "None"]);
    if(r.mode === "classic" && hasChaos("firstLetter")) details.push(["First letter given", firstLetterOf(r.word)]);
  }
  [["Judge", r.judge], ["Detective", r.roles.detective], ["Sympathizer", r.roles.sympathizer], ["Fool", r.roles.fool]]
    .forEach(([label,i]) => { if(i != null) details.push([label, list[i]]); });
  $("resultDetails").innerHTML = details.map(([k,v]) =>
    `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("");
  $("resultDetails").classList.toggle("hide", !details.length);

  const chaos = activeChaos();
  $("resultChaosList").innerHTML = chaos.map(id => `<span>${escapeHtml(CHAOS_BY_ID[id].name)}</span>`).join("");
  $("resultChaos").classList.toggle("hide", !chaos.length);

  const points = state.points || {};
  const sorted = [...list].sort((a,b) => (scores[b]||0) - (scores[a]||0));
  $("scoreTable").innerHTML = sorted.map(n =>
    `<div class="score-row"><div>${escapeHtml(n)} ${points[n] ? `<span class="small">(${signed(points[n])})</span>` : ""}</div><b>${scoreText(scores[n])}</b></div>`
  ).join("");
}
/* via: "word" | "detective" | null — how a caught imposter tried to steal the round. */
function finishRound(guessCorrect, reason, via = null){
  const winner = computeOutcome(guessCorrect, reason);
  state.outcome = {winner, guessCorrect, reason, via};
  state.points = awardPoints(winner);
  save();
  const crewWon = winner === "crew" || winner === "clear";
  sound(crewWon ? "win" : "reveal");
  haptic(crewWon ? BUZZ.win : BUZZ.reveal);
  renderResult();
  showScreen("result");
}

/* ---------------- sound (Web Audio, no assets) ---------------- */

let audioCtx = null;
function tone(freq=440, dur=.08, type="sine", gain=.035){
  try{
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq; g.gain.value = gain;
    o.connect(g); g.connect(audioCtx.destination); o.start();
    g.gain.exponentialRampToValueAtTime(.0001, audioCtx.currentTime + dur);
    o.stop(audioCtx.currentTime + dur);
  }catch(e){}
}
function sound(name){
  if(name === "flip"){ tone(520,.06,"triangle"); setTimeout(() => tone(700,.05,"triangle"), 55); }
  if(name === "pass"){ tone(340,.07,"sine"); setTimeout(() => tone(460,.07,"sine"), 75); }
  if(name === "start"){ tone(420,.08,"triangle"); setTimeout(() => tone(620,.1,"triangle"), 90); setTimeout(() => tone(820,.14,"triangle"), 200); }
  if(name === "reveal"){ tone(280,.1,"sawtooth"); setTimeout(() => tone(180,.18,"sawtooth"), 110); }
  if(name === "win"){ tone(560,.08,"triangle"); setTimeout(() => tone(740,.09,"triangle"), 90); setTimeout(() => tone(980,.18,"triangle"), 190); }
}

/* ---------------- crash / reload recovery ---------------- */

function persist(){
  if(!state.round){ localStorage.removeItem(K_ACTIVE); return; }
  try{
    localStorage.setItem(K_ACTIVE, JSON.stringify({
      v:1,
      screen: state.screen,
      round: {...state.round, imposterIds:[...state.round.imposterIds]},
      revealIndex: state.revealIndex,
      selectedVote: state.selectedVote,
      voteNobody: state.voteNobody,
      caughtIds: state.caughtIds,
      uncaughtIds: state.uncaughtIds,
      caught: state.caught,
      allCaught: state.allCaught,
      verdict: state.verdict,
      guessPath: state.guessPath,
      guessesLeft: state.guessesLeft,
      pathLocked: state.pathLocked,
      detectivePick: state.detectivePick,
      outcome: state.outcome,
      points: state.points,
      timerEndAt: state.timerEndAt,
      timerRemaining: state.timerRemaining,
      timerPaused: state.timerPaused,
      timerFired: state.timerFired
    }));
  }catch(e){}
}
function clearRound(){
  stopTimer();
  state.round = null;
  state.outcome = null;
  state.points = null;
  localStorage.removeItem(K_ACTIVE);
}
function restoreRound(){
  const snap = readJSON(K_ACTIVE, null);
  if(!snap || snap.v !== 1 || !snap.round) return false;
  if(!screens.includes(snap.screen) || snap.screen === "setup") return false;
  const r = snap.round;
  if(!Array.isArray(r.roster) || r.roster.length < 3 || !Array.isArray(r.imposterIds)) return false;

  /* Rounds saved before multi-rule chaos had a single chaos object, no roles and
     actualImposterCount instead of voteSize: normalize them so they still play. */
  const idx = x => Number.isInteger(x) ? x : null;
  const savedRoles = r.roles && typeof r.roles === "object" ? r.roles : {};
  state.round = {
    ...r,
    imposterIds: new Set(r.imposterIds),
    voteSize: Number(r.voteSize ?? r.actualImposterCount) || 1,
    chaos: Array.isArray(r.chaos) ? r.chaos.filter(id => CHAOS_BY_ID[id]) : [],
    roles: {sympathizer:idx(savedRoles.sympathizer), fool:idx(savedRoles.fool), detective:idx(savedRoles.detective)},
    judge: idx(r.judge),
    votes: Array.isArray(r.votes) ? r.votes : [],
    cleared: Array.isArray(r.cleared) ? r.cleared : []
  };
  state.revealIndex = Math.min(Number(snap.revealIndex) || 0, r.roster.length - 1);
  state.selectedVote = Array.isArray(snap.selectedVote) ? snap.selectedVote : [];
  state.voteNobody = !!snap.voteNobody;
  state.caughtIds = Array.isArray(snap.caughtIds) ? snap.caughtIds : [];
  state.uncaughtIds = Array.isArray(snap.uncaughtIds) ? snap.uncaughtIds : [];
  state.caught = !!snap.caught;
  state.allCaught = !!snap.allCaught;
  state.verdict = typeof snap.verdict === "string" ? snap.verdict : (state.caught ? "caught" : "missed");
  state.guessPath = snap.guessPath === "word" || snap.guessPath === "detective" ? snap.guessPath : null;
  state.guessesLeft = Number(snap.guessesLeft) || (hasChaos("twoGuesses") ? 2 : 1);
  state.pathLocked = !!snap.pathLocked;
  state.detectivePick = idx(snap.detectivePick);
  state.outcome = snap.outcome || null;
  state.points = snap.points || null;
  state.timerEndAt = snap.timerEndAt ?? null;
  state.timerRemaining = Number(snap.timerRemaining) || 0;
  state.timerPaused = !!snap.timerPaused;
  state.timerFired = !!snap.timerFired;

  switch(snap.screen){
    case "rules":      renderRules(); break;
    case "reveal":     prepareReveal(); break;      // always restores face-down, never leaks a card
    case "briefing":   renderBriefing(); break;
    case "discussion": renderDiscussion(); runTimer(); break;
    case "vote":       buildVote(); break;
    case "verdict":    renderVerdict(); break;
    case "guess":      renderGuess(); break;
    case "result":
      if(!state.outcome){ clearRound(); return false; }
      renderResult();
      break;
    default: return false;
  }
  showScreen(snap.screen);
  toast("Round restored where you left off.");
  return true;
}

/* ---------------- events ---------------- */

$("addPlayer").addEventListener("click", () => {
  const v = $("playerInput").value.trim();
  if(!v) return;
  if(players.some(p => p.toLowerCase() === v.toLowerCase())){ toast("That name is already in the list."); haptic(BUZZ.error); return; }
  if(players.length >= 20){ toast("Maximum 20 players."); haptic(BUZZ.error); return; }
  players.push(v);
  $("playerInput").value = "";
  save(); renderPlayers(); haptic(BUZZ.tap);
  $("playerInput").focus();
});
$("playerInput").addEventListener("keydown", e => { if(e.key === "Enter") $("addPlayer").click(); });
$("clearPlayers").addEventListener("click", () => { players = []; save(); renderPlayers(); haptic(BUZZ.tap); });
$("resetScoresSetup").addEventListener("click", resetScores);
$("resetScoresResult").addEventListener("click", resetScores);

$("toggleCustom").addEventListener("click", () => $("customForm").classList.toggle("hide"));
$("cancelCustom").addEventListener("click", () => $("customForm").classList.add("hide"));
$("saveCustom").addEventListener("click", () => {
  const category = $("customCategory").value.trim();
  const word = $("customWord").value.trim();
  const hint = $("customHint").value.trim();
  if(!category || !word || !hint){ toast("Fill in category, word and hint."); haptic(BUZZ.error); return; }
  customDeck.push({category, word, hints:{easy:hint, medium:hint, hard:hint}});
  localStorage.setItem(K_CUSTOM, JSON.stringify(customDeck));
  ["customCategory","customWord","customHint"].forEach(id => $(id).value = "");
  $("customForm").classList.add("hide");
  populateCategories(); loadSettings();
  toast("Custom word saved."); haptic(BUZZ.tap);
});

SETTING_IDS.concat(TOGGLE_IDS).forEach(id => $(id).addEventListener("change", () => {
  if(id === "imposterMode") applyModeUI();
  if(id === "chaosMode" || id === "chaosRandom" || id === "imposterCount") renderChaosSetup();
  saveSettings();
}));

$("startGame").addEventListener("click", startGame);

$("secretCard").addEventListener("click", () => { state.flipped ? hideCard() : flipCard(); });
$("secretCard").addEventListener("keydown", e => {
  if(e.key === "Enter" || e.key === " "){ e.preventDefault(); $("secretCard").click(); }
});
$("revealDone").addEventListener("click", hideCard);
$("startReveal").addEventListener("click", () => { haptic(BUZZ.next); startReveal(); });
$("nextPlayer").addEventListener("click", () => {
  haptic(BUZZ.next);
  state.revealIndex++;
  if(state.revealIndex >= roster().length){ startBriefing(); return; }
  prepareReveal();
});

$("startDiscussion").addEventListener("click", () => {
  startTimerFresh();
  renderDiscussion();
  runTimer();
  sound("start"); haptic(BUZZ.start);
  showScreen("discussion");
});
$("pauseTimer").addEventListener("click", () => {
  if(!state.round || state.round.discussionTime <= 0){ toast("No timer is enabled."); return; }
  if(state.timerPaused){
    state.timerEndAt = Date.now() + state.timerRemaining * 1000;
    state.timerPaused = false;
    runTimer();
  }else{
    state.timerRemaining = timerSecondsLeft();
    state.timerEndAt = null;
    state.timerPaused = true;
    stopTimer();
  }
  renderTimer(); haptic(BUZZ.tap); persist();
});
$("finishDiscussion").addEventListener("click", () => {
  stopTimer();
  state.selectedVote = []; state.voteNobody = false;
  buildVote();
  haptic(BUZZ.tap);
  showScreen("vote");
});

$("lockVote").addEventListener("click", () => {
  if(!state.round) return;
  if(!voteReady()){
    if(!state.round.randomImposters) toast(`Select exactly ${state.round.voteSize}.`);
    haptic(BUZZ.error);
    return;
  }
  resolveVote();
  sound("reveal"); haptic(BUZZ.reveal);
  renderVerdict();
  showScreen("verdict");
});

$("revealSolution").addEventListener("click", () => {
  const v = state.verdict;
  if(v === "retry"){
    sound("pass"); haptic(BUZZ.tap);
    state.selectedVote = []; state.voteNobody = false;
    buildVote();
    showScreen("vote");
  }else if(v === "caught"){
    if(!guessWordAllowed() && !detectiveNamingAllowed()){ finishRound(false, "caught"); return; }
    sound("pass"); haptic(BUZZ.tap);
    startLastChance();
    renderGuess();
    showScreen("guess");
  }else if(v === "fool" || v === "clear" || v === "empty"){
    finishRound(false, v);
  }else{
    finishRound(false, "missed");
  }
});
$("submitGuess").addEventListener("click", () => {
  const guess = $("guessInput").value.trim();
  if(!guess){ toast("Enter a guess first."); haptic(BUZZ.error); return; }
  if(isCorrectGuess(guess, state.round)){ finishRound(true, "caught", "word"); return; }
  state.guessesLeft--;
  if(state.guessesLeft > 0){
    state.pathLocked = true;     // a word attempt was made: no switching to the detective now
    $("guessInput").value = "";
    toast(`Wrong. ${state.guessesLeft} more ${state.guessesLeft === 1 ? "try" : "tries"}.`);
    haptic(BUZZ.error);
    renderGuess();
    persist();
    return;
  }
  finishRound(false, "caught", "word");
});
$("guessInput").addEventListener("keydown", e => { if(e.key === "Enter") $("submitGuess").click(); });
$("choosePathWord").addEventListener("click", () => choosePath("word"));
$("choosePathDetective").addEventListener("click", () => choosePath("detective"));
$("detectiveGrid").addEventListener("click", e => {
  const btn = e.target.closest(".vote-btn");
  if(!btn || !state.round) return;
  const id = Number(btn.dataset.id);
  state.detectivePick = state.detectivePick === id ? null : id;
  haptic(BUZZ.tap);
  renderGuess();
  persist();
});
$("submitDetective").addEventListener("click", () => {
  if(state.detectivePick == null) return;
  finishRound(state.detectivePick === state.round.roles.detective, "caught", "detective");
});

$("newRound").addEventListener("click", startGame);
$("backSetup").addEventListener("click", () => { clearRound(); showScreen("setup"); });
$("endRound").addEventListener("click", () => {
  if(!confirm("End this round and go back to setup? Nothing is scored.")) return;
  clearRound();
  showScreen("setup");
});

document.addEventListener("visibilitychange", () => {
  if(!document.hidden && state.screen === "discussion") renderTimer();
});
window.addEventListener("beforeunload", stopTimer);

/* ---------------- boot ---------------- */

buildChaosRuleList();   // before loadSettings, which restores the ticks
populateCategories();
loadSettings();
applyModeUI();
renderPlayers();
if(!restoreRound()) showScreen("setup");
