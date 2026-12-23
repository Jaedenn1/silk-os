// DR-009 round 7 (owner request on #155, Dec 18 2026): games are
// grey, special games are gold. "Special" is the owner's definition,
// verbatim: "The special games are the CFP games and bowl games that
// have a ranked team in them."
//
// Grounding, from the live mirrored data (D1 silk_calendar_events_v2,
// pulled Dec 18 2026): SILK has no sports category — the wall
// calendar mirror maps its sports events to category "other"
// (DEPLOY-AND-IMPORT.md: sports→other), where they sit mixed with
// genuine "other" events. Every one of the 52 mirrored games — and
// nothing else in any category — is an "other" event whose title is
// a matchup, "<Team> vs <Team> — <event name>". The observed title
// patterns the classifier is built on:
//   - ranked teams carry a parenthesised marker in the matchup part:
//     "(9) Indiana vs (8) BYU", "Cincinnati vs (13) Alabama";
//   - CFP games name the playoff in the event name: "— CFP First
//     Round", "— Rose Bowl Game — CFP Quarterfinal", "— CFP
//     National Championship";
//   - bowl games carry "Bowl" in the event name: "— Valero Alamo
//     Bowl", "— Duke's Mayo Bowl".
// So:
//   game    = category "other" with a " vs " matchup title;
//   special = the title names the CFP, OR the event name is a bowl
//             AND the matchup carries a (N) ranking marker.
// A ranked team alone is NOT enough (a ranked championship or
// regular game stays grey), and neither is a bowl alone (an
// unranked bowl stays grey) — both halves of the owner's rule.
const RANK_MARKER = /\(\d{1,2}\)/;
const CFP_MARKER = /\bCFP\b/;

/**
 * @param {string} category
 * @param {string} title
 * @returns {"special" | "game" | null} the game's tier, or null when
 * the event is not a game at all (its category colour stands).
 */
export function gameTierForTitle(category, title) {
  if (category !== "other" || typeof title !== "string") return null;
  if (!title.includes(" vs ")) return null;
  const nameStart = title.indexOf(" — ");
  const matchup = nameStart >= 0 ? title.slice(0, nameStart) : title;
  const eventName = nameStart >= 0 ? title.slice(nameStart + 3) : "";
  if (CFP_MARKER.test(title)) return "special";
  if (eventName.includes("Bowl") && RANK_MARKER.test(matchup)) return "special";
  return "game";
}

/**
 * @param {{ category?: string, title?: string } | null | undefined} event
 * @returns {"special" | "game" | null}
 */
export function gameTierFor(event) {
  return gameTierForTitle(event?.category, event?.title);
}
