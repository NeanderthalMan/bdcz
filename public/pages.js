/* Every place in the app, and every word it uses that needs explaining — one list (bc-ip8t0.10).
 *
 * **Why one list.** Find (public/find.js) and Settings (public/config.js) both list the
 * app's pages, and each used to keep its own copy: the same page was "This machine" in
 * one and "Admin" in the other, and Flow, Requirements and Sounds wore a different icon
 * in each. Two copies of a fact disagree as soon as one of them is edited, so both now
 * read this one. test/pagenames.mjs fails the build if config.js names a page here by a
 * label or icon of its own.
 *
 * **Why the glossary is here too.** The words the screens use without stopping to explain
 * them — advocate, endorse, effort, held, the merge queue — are the other fact two places
 * kept separately (a tooltip here, a paragraph in a doc there). `TERMS` is the one
 * explanation of each: /glossary draws it whole, and a screen that wants to explain a
 * word on its first appearance asks `explain(word)` for the same sentence.
 *
 * Loaded eagerly by index.html (Settings is built from it) and by public/glossary.html,
 * and by public/viewbar.js on demand just before find.js on every other page.
 */
(() => {
  'use strict';
  if (window.beadcause?.pages) return;

  /**
   * Every place, keyed by a short id. `label` and `icon` are what every list draws;
   * `href` is what a tap loads; `words` are what Find also matches, so `prs` finds the
   * merge queue and `deploys` finds Releases. `term`, on a place whose name is itself a
   * word of this app's, is the glossary entry Find prints under it — that list is where
   * most people meet the word first.
   */
  const PLACES = {
    inbox: { label: 'Inbox', icon: '📥', href: '/', words: 'home questions merges waiting' },
    work: { label: 'Work', icon: '🛠️', href: '/?kind=epics', words: 'efforts epics board pipeline chats' },
    open: { label: 'Beads — open', icon: '🧿', href: '/?kind=bead', words: 'is:open all beads tracker live' },
    closed: { label: 'Beads — closed', icon: '🧿', href: '/#history?status=closed', words: 'is:closed ledger history done closed' },
    ledger: { label: 'Beads — ledger', icon: '📜', href: '/#history', words: 'is:all ledger history everything', term: 'ledger' },
    advocates: { label: 'Advocate console', icon: '📣', href: '/#advocates', words: 'advocates monitor sessions roster', term: 'advocate' },
    mergeQueue: { label: 'Merge queue', icon: '🚢', href: '/#advocates?tab=prs', words: 'prs pulls pull requests queue', term: 'merge queue' },
    mirror: { label: 'Mirror', icon: '🪞', href: '/#advocates?tab=mirror', words: 'mirror device screen', term: 'mirror' },
    releases: { label: 'Releases', icon: '🚀', href: '/#releases', words: 'deploys shipping releases' },
    settings: { label: 'Settings', icon: '⚙️', href: '/#config', words: 'config space advocate settings' },
    allSettings: { label: 'All settings', icon: '🗂', href: '/#config?p=all', words: 'config keys every setting' },
    endorse: { label: 'Endorsement queue', icon: '🗳️', href: '/endorse', words: 'endorse held unendorsed', term: 'endorse' },
    chats: { label: 'Chats', icon: '💬', href: '/console', words: 'console chats chat sessions conversations' },
    admin: { label: 'Admin', icon: '⏸', href: '/admin', words: 'admin daemon this machine pause trackers' },
    foundations: { label: 'Foundations', icon: '⚖️', href: '/foundations', words: 'agents kinds permissions', term: 'foundations' },
    requirements: { label: 'Requirements', icon: '📐', href: '/requirements', words: 'requirements coverage' },
    flow: { label: 'Flow', icon: '🗺', href: '/flow', words: 'flow lifecycle map' },
    skills: { label: 'Skills', icon: '🧰', href: '/skills', words: 'skills library b7e' },
    sounds: { label: 'Sounds', icon: '🔊', href: '/sounds', words: 'sounds audition notifications' },
    terminal: { label: 'Terminal', icon: '⌨️', href: '/terminal', words: 'terminal shell term' },
    glossary: { label: 'Glossary', icon: '📖', href: '/glossary', words: 'glossary words terms meaning help jargon' },
    demo: { label: 'Demo mode', icon: '🎬', href: '/demo', words: 'demo candidates green' },
  };

  /**
   * The words, each with one sentence. `term` is the word as the screen prints it;
   * `aka` are the other spellings a reader may have met (in an older doc, in the
   * config file), so the glossary can say "same thing" instead of leaving two entries.
   * Kept short on purpose: this is what a word means, not how its machinery works —
   * the docs table in README.md is where the machinery is.
   */
  const TERMS = [
    { term: 'bead', def: 'One piece of work in the tracker: a title, a description, a status, and the beads it depends on.' },
    { term: 'effort', aka: ['epic', 'beadepic'], def: 'A top-level bead that groups the work under it. Everything you start is an effort; the beads under it are its steps.' },
    { term: 'question', def: 'A bead an agent filed because it needs you to decide something. It waits in the Inbox until you answer.' },
    { term: 'space', def: 'A named set of repos with its own muting and quiet hours — "Personal", "Work". The picker at the top switches between them.' },
    { term: 'repo', def: 'A checkout on this Mac whose beads beadcause reads and works.' },
    { term: 'chat', aka: ['chat session', 'console'], def: 'A conversation with a Claude session, opened from Chats. One chat is one session.' },
    { term: 'advocate', def: 'The agent that looks after one repo’s queue: it picks the next ready bead and opens a session on it.' },
    { term: 'planner', def: 'The agent that writes an effort’s plan — which beads, in what order — before any are worked.' },
    { term: 'worker', def: 'One session opened on one bead, to do that bead’s work and deliver it.' },
    { term: 'endorse', def: 'Say yes to a bead an agent filed, so the advocates may work it. Until then it is unendorsed.' },
    { term: 'unendorsed', def: 'Filed by an agent and not yet endorsed by you: no session will be opened on it.' },
    { term: 'held', def: 'Claimed by one Mac, so another Mac sharing the tracker does not open a second window on it.' },
    { term: 'reclaim', def: 'Ask each open session window whether it is still working, and free the slot of any that has gone, so its bead can be worked again.' },
    { term: 'merge queue', def: 'The one place pull requests are merged, one at a time, after their checks — so two sessions never race to merge.' },
    { term: 'gate', def: 'The test run a change has to pass before it may be delivered.' },
    { term: 'docket', def: 'Everything said about one question — the ask, the answers, what it blocks — on one page.' },
    { term: 'ledger', def: 'Every bead, open and closed, in the order things happened to them.' },
    { term: 'foundations', def: 'What each kind of agent is and what it may do — its standing instructions and permissions.' },
    { term: 'mirror', def: 'Follows what another of your devices is showing, so the phone in your hand can see what the Mac is looking at.' },
    { term: 'observing', def: 'A second daemon that reads the trackers but does not act on them — for trying a change safely.' },
    { term: 'hot-swap', def: 'The daemon taking up newly deployed code without a restart: a small router stays up and hands requests to the fresh code. "Not live" means a deploy will not take effect until it is fixed.' },
    { term: 'scope', def: 'What a view is narrowed to — one space, one repo, or everything.' },
  ];

  const norm = (s) => String(s || '').trim().toLowerCase();

  /** The place with this id, or null. */
  const place = (id) => (Object.prototype.hasOwnProperty.call(PLACES, id) ? PLACES[id] : null);

  /** The one-sentence explanation of a word as the screen prints it, or `''`. */
  function explain(word) {
    const w = norm(word).replace(/s$/, '');
    const hit = TERMS.find((t) => norm(t.term) === w || norm(t.term) === norm(word) || (t.aka || []).some((a) => norm(a) === w));
    return hit ? hit.def : '';
  }

  /** The glossary's own anchor for a word — `/glossary#merge-queue`. */
  const anchor = (word) => `${PLACES.glossary.href}#${norm(word).replace(/[^a-z0-9]+/g, '-')}`;

  window.beadcause = window.beadcause || {};
  window.beadcause.pages = { PLACES, TERMS, place, explain, anchor, list: () => Object.values(PLACES) };
})();
