/* ---------- DATA: chaos rules ----------
   Chaos mode only runs in Classic mode. Several rules can be active in one round.

   id       stable key, saved in settings and in an active round
   side     "imposter" | "crew" | "neutral": who the rule helps (groups the setup list)
   name     short title shown on the cards
   rule     the text everyone reads, in setup and during the round
   clashes  ids that can never be active together with this one (checked both ways)
   role     true for rules that secretly give one crew member a role; each role
            takes a crew member, so these are limited by player count in app.js */

const CHAOS_SIDES = [
  { id:"imposter", title:"Helps the imposter" },
  { id:"crew",     title:"Helps the crew" },
  { id:"neutral",  title:"Neutral" }
];

const CHAOS_RULES = [
  { id:"noNouns",     side:"imposter", name:"No nouns",
    rule:"Clues must be verbs or adjectives. No naming things.",
    clashes:["silent"] },
  { id:"silent",      side:"imposter", name:"Silent round",
    rule:"Nobody speaks while giving clues. Act your clue out with gestures only.",
    clashes:["noNouns","fourLetters"] },
  { id:"fourLetters", side:"imposter", name:"Exactly four letters",
    rule:"Every clue must be exactly four letters long.",
    clashes:["silent"] },
  { id:"firstLetter", side:"imposter", name:"First letter",
    rule:"The imposter also knows the first letter of the secret word." },
  { id:"twoGuesses",  side:"imposter", name:"Two guesses",
    rule:"A caught imposter gets two tries at guessing the secret word.",
    clashes:["noLastGuess"] },
  { id:"sympathizer", side:"imposter", name:"Sympathizer", role:true,
    rule:"One crew member secretly wants the imposter to get away, but is not told who it is. They win (+4) only if no imposter is caught and they are not voted out themselves." },
  { id:"fool",        side:"imposter", name:"Fool", role:true,
    rule:"One crew member secretly wins (+5) only if the group votes them out." },

  { id:"detective",   side:"crew", name:"Detective", role:true,
    rule:"One crew member secretly knows who the imposter is. A caught imposter can still win by naming the detective, who then loses a point." },
  { id:"noLastGuess", side:"crew", name:"No last guess",
    rule:"A caught imposter does not get to guess the secret word.",
    clashes:["twoGuesses"] },
  { id:"secondVote",  side:"crew", name:"Second vote",
    rule:"If the vote misses, the accused are shown innocent and the group votes once more." },

  { id:"pass",        side:"neutral", name:"Pass",
    rule:"Each player may pass once. Anyone who passes gives their clue at the end of the round." },
  { id:"maybeNobody", side:"neutral", name:"Maybe nobody",
    rule:"There might be no imposter this round. The vote gets a No one option." },
  { id:"judge",       side:"neutral", name:"Judge",
    rule:"A random player is the judge. No open discussion: after the clues, only the judge may ask questions, then the judge alone decides the vote. A right call earns a crew judge +2, a wrong one costs them a point." }
];
