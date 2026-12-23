// The beadcause menu bar icon (bc-rme1a).
//
// A status item, not an app with a window: it shows whether the daemon is answering and
// how many beads are asking you, and its menu opens the web app (or one of its boards)
// and starts, stops or restarts the daemon. Everything it shows comes from the same
// endpoints scripts/statusline.sh reads — /api/health, /api/spaces, /api/questions — so
// the icon and the Claude Code status line cannot disagree about what is going on.
//
// Built and loaded by scripts/install.sh, which compiles this one file with swiftc into
// ~/Library/Application Support/beadcause/Beadcause.app and runs it as the
// n12n.beadcause.tray LaunchAgent. No Xcode project: one file, AppKit, nothing else.
//
// Its environment comes from that plist:
//   BEADCAUSE_ROOT        the checkout — scripts/service.mjs lives there
//   BEADCAUSE_NODE        the node install.sh found; a login-time PATH may not have it
//   BEADCAUSE_LOG         the daemon's log, for "Show log"
//   BEADCAUSE_CONFIG_DIR  optional; ~/.config/beadcause otherwise
//   BEADCAUSE_BROWSER     optional; an app name for `open -a`, as open-monitor.sh takes
//   BEADCAUSE_TRAY_DUMP   set: after the first poll, print the icon's title and its menu
//                         to stdout and exit 0 — a check that needs no click and no
//                         Accessibility grant; the HUD's activity is printed after it
//   BEADCAUSE_TRAY_HUD_PNG with DUMP: also render the HUD, as the icon's daemon would
//                         show it, to this PNG path — a look at it without a click
//
// The port and token are read from config.json on every poll rather than once, so a
// re-pair or a port change is picked up without restarting the icon.
//
// It knows about more than one daemon (bc-1gqa7). This Mac's is always first; every
// distinct url under config.json's `remoteWorkspaces` is another — neo-studio, today,
// which serves the personal workspaces while this Mac serves the work one. All of them are
// polled, the menu lists each with its count, and picking one switches what the icon shows
// and which daemon the page links open. The pick is remembered across relaunches. Start,
// Stop and Restart always mean this Mac's daemon: the icon has no way to drive a remote one.
//
// Live sessions (bc-vvpvs): each daemon's /api/live-sessions is polled too, and the menu has a
// "Live sessions" submenu per daemon. Picking one on this Mac raises its iTerm window
// (/api/session-focus, action "raise"); picking one on a remote asks this Mac's daemon to
// open an iTerm window attached to it over ssh + tmux (/api/remote-attach), using the
// `ssh` destination that remote's remoteWorkspaces entry names. Both go through this Mac's
// daemon, so the AppleScript and the tmux quoting live in one place (lib/remotewait.js).
// A remote session is shown as a tab of its workspace's tmux -CC watch window (bc-su2xm).
//
// Talk to the advocate (bc-su2xm): per daemon, a submenu of every workspace it serves. A
// click POSTs /api/advocate-session to this Mac's daemon, which opens an interactive claude
// under that workspace's advocate foundation — here in iTerm, or on the remote in tmux and
// then shown as a tab of the workspace's -CC watch.
//
// Quit exits 0, and the plist's KeepAlive is {SuccessfulExit: false}: a crash is
// restarted, Quit stays quit until the next login.
//
// It keeps itself current: when this file changes on disk after it started — a deploy
// fast-forwarding main is exactly that — it exits 75, and scripts/tray.sh, which is what
// the LaunchAgent really runs, rebuilds it and starts the new one. Only a change *after*
// launch counts, so a source that will not compile cannot turn into a restart loop: the
// old binary is relaunched, sees the same file it started with, and stays up.
//
// The activity HUD (bc-4jcpe): a left click on the icon drops a popover under it that
// shows what is happening *right now* on the daemon the icon follows — every advocate
// worker and the bead it is on, every interactive session and whether it is busy, what
// each advocate will pick up next and why it is holding off, and the merge and release
// queues. It reads /api/work (the Work page's payload) and /api/queues, polls them every
// few seconds while it is open, and every 20s otherwise so the icon can carry a count of
// what is being worked. A right click (or ⌃/⌥-click) is the menu above, unchanged, and
// the HUD's own ⋯ button opens it too. SwiftUI, because a live list is what it is for;
// it ships in the SDK, so the build is still one swiftc call.
//
// Around it: each daemon's /api/poll is long-polled (`want=presence`, so the daemon does
// not sweep `bd` for us), and any event on its bus refreshes that daemon's activity at
// once — the 20s and 4s polls are the floor, not the pace. Each refresh is diffed against
// the last, and what moved — a worker finishing or delivering, a retry, a worker that has
// gone idle or run long, a merge hitting conflicts, a merge, a release going live — is a
// notification whose click opens the bead or the pull request. While the HUD is open each
// running session's transcript tail is read (/api/session-log, `peek=1` so the read does
// not hold a focused window open) for its last tool call. With more than one daemon the
// HUD can show every machine in one list, each row tagged with its host.
//
//   BEADCAUSE_TRAY_SELFTEST=1  run the parse/diff checks against canned payloads and exit

import AppKit
import SwiftUI
import UserNotifications

enum Env {
  static let vars = ProcessInfo.processInfo.environment
  static let home = NSHomeDirectory()
  static let root = vars["BEADCAUSE_ROOT"] ?? ""
  static let node = vars["BEADCAUSE_NODE"] ?? "/usr/bin/env"
  static let log = vars["BEADCAUSE_LOG"] ?? "\(home)/Library/Logs/beadcause.log"
  static let configDir = vars["BEADCAUSE_CONFIG_DIR"] ?? "\(home)/.config/beadcause"
  static let browser = vars["BEADCAUSE_BROWSER"] ?? ""
  static let source = vars["BEADCAUSE_TRAY_SOURCE"] ?? "\(root)/macos/BeadcauseTray.swift"
  static let dump = vars["BEADCAUSE_TRAY_DUMP"] != nil
  static let selfTest = vars["BEADCAUSE_TRAY_SELFTEST"] != nil
}

func modified(_ path: String) -> Date? {
  (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date
}

/// The exit code that asks scripts/tray.sh for a rebuild and a relaunch.
let sourceChanged: Int32 = 75

/// One daemon the icon can show: this Mac's, or one named by `remoteWorkspaces`.
struct Instance {
  let id: String        // "local", or the remote's base url
  let label: String     // "This Mac", or the remote's host — "neo-studio"
  let base: String
  let token: String
  var ssh: String? = nil  // a remote's ssh destination, from remoteWorkspaces — what attaching needs
  var local: Bool { id == "local" }

  /// A page of the web app, with the token riding as `?t=` — every page picks it up,
  /// stores it and strips it from the address bar, so a browser profile that was never
  /// paired still gets in.
  func page(_ path: String) -> String {
    guard !token.isEmpty else { return base + path }
    let t = token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? token
    return base + path + (path.contains("?") ? "&" : "?") + "t=\(t)"
  }
}

struct Config {
  var port = 4318
  var token = ""
  var remotes: [Instance] = []

  /// A token kept in a `.key` file (bc-edydr, lib/apitoken.js): config.json no longer
  /// carries any. A bare name is relative to the config directory.
  static func keyFile(_ name: String) -> String {
    let p = name.hasPrefix("/") ? name : "\(Env.configDir)/\(name)"
    guard let s = try? String(contentsOfFile: p, encoding: .utf8) else { return "" }
    return s.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  static func load() -> Config {
    var c = Config()
    let url = URL(fileURLWithPath: "\(Env.configDir)/config.json")
    guard let data = try? Data(contentsOf: url),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return c }
    if let p = obj["port"] as? Int, p > 0 { c.port = p }
    if let t = obj["token"] as? String, !t.isEmpty { c.token = t } else { c.token = keyFile("api-token.key") }
    // Several workspaces usually name the same daemon; one instance per distinct url, in
    // workspace-name order so the menu does not reshuffle between polls. A url with a
    // trailing slash is the same daemon as one without.
    if let block = obj["remoteWorkspaces"] as? [String: Any] {
      var seen = Set<String>()
      for name in block.keys.sorted() {
        guard let entry = block[name] as? [String: Any],
              var u = entry["url"] as? String, u.hasPrefix("http") else { continue }
        while u.hasSuffix("/") { u.removeLast() }
        let ssh = (entry["ssh"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        guard seen.insert(u).inserted else {
          // The first entry for a url may not carry the ssh a later one does.
          if let ssh, let i = c.remotes.firstIndex(where: { $0.id == u }), c.remotes[i].ssh == nil { c.remotes[i].ssh = ssh }
          continue
        }
        let host = URL(string: u)?.host ?? u
        let label = host.split(separator: ".").first.map(String.init) ?? host
        var tok = entry["token"] as? String ?? ""
        if tok.isEmpty, let f = entry["tokenFile"] as? String, !f.isEmpty { tok = keyFile(f) }
        c.remotes.append(Instance(id: u, label: label, base: u, token: tok, ssh: ssh))
      }
    }
    return c
  }

  // Loopback rather than baseUrl's tailnet address, for open-monitor.sh's reason: this
  // icon is on the Mac serving it, and loopback works before the network is up.
  var base: String { "http://127.0.0.1:\(port)" }

  var local: Instance { Instance(id: "local", label: "This Mac", base: base, token: token) }
  var instances: [Instance] { [local] + remotes }
}

struct Space {
  let name: String
  let count: Int
  let quiet: Bool
  let muted: Bool
  let workspaces: [String]    // in the order the space lists them

  /// The space as an address segment — lib/spaces.js `spaceSlug`, which the scoped
  /// addresses `/bdcoz/<space>/<workspace>` are written with (bc-xnj67).
  var slug: String {
    let lowered = name.trimmingCharacters(in: .whitespaces).lowercased()
    var out = "", dash = false
    for ch in lowered.unicodeScalars {
      if ("a"..."z").contains(ch) || ("0"..."9").contains(ch) { out.unicodeScalars.append(ch); dash = false }
      else if !dash { out += "-"; dash = true }
    }
    return out.trimmingCharacters(in: CharacterSet(charactersIn: "-"))
  }
}

/// lib/spaces.js `SCOPE_ROOT` — the first segment of a scoped address.
let scopeRoot = "bdcoz"

/// One row of /api/live-sessions.
struct Live {
  let pid: Int
  let sessionId: String
  let name: String
  let workspace: String?
  let bead: String?
  let age: String?
  let tmuxSession: String?

  init?(_ o: [String: Any]) {
    guard let pid = o["pid"] as? Int, let sid = o["sessionId"] as? String else { return nil }
    self.pid = pid
    sessionId = sid
    name = o["name"] as? String ?? ""
    workspace = o["workspace"] as? String
    bead = o["bead"] as? String
    age = o["transcriptAge"] as? String
    tmuxSession = o["session"] as? String
  }

  /// The menu row: the session's name (its /rename), else its bead, else its id — then
  /// where it is and how recently it wrote.
  ///
  /// A session nobody renamed carries Claude Code's default, the directory's basename plus
  /// a hash (`beadcause-a3`), which only repeats the workspace the tail already shows. When
  /// the daemon knows its bead, the bead id is shown instead (bc-6cpc9). A name the session
  /// gave itself has a space in it (`beadcause - tray names`) and is kept, and so is one
  /// that already says the bead.
  var title: String {
    let given = name.contains(" ")
    let label: String
    if let bead, !given, !name.contains(bead) {
      label = bead
    } else {
      label = !name.isEmpty ? name : (bead ?? String(sessionId.prefix(8)))
    }
    let tail = [workspace, age].compactMap { $0 }.joined(separator: " · ")
    return tail.isEmpty ? label : "\(label)  —  \(tail)"
  }
}

struct Snapshot {
  var known = false     // false until the first poll comes back
  var up = false
  var spaces: [Space] = []
  var sessions: Int?
  var byWorkspace: [String: Int] = [:]   // questions asking you, per workspace
  var live: [Live]? = nil                 // nil: the daemon predates /api/live-sessions, or did not answer
  var asking: Int { spaces.reduce(0) { $0 + $1.count } }
}

// MARK: - the activity HUD (bc-4jcpe)

/// ISO-8601 with or without fractional seconds — the daemon writes both.
func isoDate(_ v: Any?) -> Date? {
  guard let s = v as? String, !s.isEmpty else { return nil }
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let d = f.date(from: s) { return d }
  f.formatOptions = [.withInternetDateTime]
  return f.date(from: s)
}

/// "now", "40s", "12m", "3h", "2d" — short enough for a row's tail.
func ago(_ d: Date?, now: Date = Date()) -> String {
  guard let d else { return "" }
  let s = Int(now.timeIntervalSince(d))
  if s < 10 { return "now" }
  if s < 60 { return "\(s)s" }
  if s < 3600 { return "\(s / 60)m" }
  if s < 86400 { return "\(s / 3600)h" }
  return "\(s / 86400)d"
}

/// Which daemon a row came from: its Instance id (what an action is sent to) and its label
/// (what the combined view prints beside it).
struct Origin: Equatable {
  var inst = "local"
  var host = "This Mac"
}

/// When a worker looks stuck (bc-4jcpe): thresholds, so the self-test and the view agree.
enum Stuck {
  static let idleAfter: TimeInterval = 10 * 60
  static let longAfter: TimeInterval = 45 * 60
}

/// One advocate worker: a claude window the daemon opened on a bead.
struct HudWorker: Identifiable {
  var id: String { "\(origin.inst)/\(workspace)/\(bead)" }
  var origin = Origin()
  let bead: String
  let title: String
  let workspace: String
  let at: Date?           // launched
  let attempt: Int
  let planning: Bool
  let ended: Bool
  var status: String?     // "busy" | "idle" | nil (not matched to a session yet)
  var statusAt: Date? = nil  // when the session last changed status — "idle for 12m"
  let batch: Int          // other beads this window holds
  var pid: Int?
  var phase: String? = nil   // lib/activity.js, what the worker said it is doing
  var detail: String? = nil

  /// Why this worker deserves a look, or nil. Attempt ≥2 is a retry already; a window idle
  /// for ten minutes has stopped without ending; one running for 45 has lost its way more
  /// often than not.
  func concern(now: Date = Date()) -> String? {
    if ended { return nil }
    if attempt >= 2 { return "attempt \(attempt)" }
    if status == "idle", let t = statusAt ?? at, now.timeIntervalSince(t) >= Stuck.idleAfter { return "idle \(ago(t, now: now))" }
    if let t = at, now.timeIntervalSince(t) >= Stuck.longAfter { return "running \(ago(t, now: now))" }
    return nil
  }
}

/// One interactive session — someone (or a handoff) working by hand.
struct HudSession: Identifiable {
  var id: String { "\(origin.inst)/\(sessionId)" }
  var origin = Origin()
  let pid: Int
  let sessionId: String
  let name: String
  let workspace: String
  let where_: String
  let bead: String?
  let busy: Bool
  let at: Date?
}

struct HudNext: Identifiable {
  var id: String { "\(origin.inst)/\(workspace)/\(bead)" }
  var origin = Origin()
  let workspace: String
  let bead: String
  let title: String
  let priority: Int?
}

/// An advocate's state in a line: only the ones with something to say are kept.
struct HudAdvocate: Identifiable {
  var id: String { "\(origin.inst)/\(workspace)" }
  var origin = Origin()
  let workspace: String
  let note: String
  let queue: Int
  let workers: Int
  let paused: Bool
}

struct HudQueued: Identifiable {
  var id: String { "\(origin.inst)/\(kind)/\(key)" }
  var key: String { "\(workspace)#\(number.map(String.init) ?? bead ?? title)" }
  var origin = Origin()
  let kind: String        // "merge" | "release"
  let workspace: String
  let number: Int?
  let title: String
  let stage: String       // its label
  let stageId: String     // lib/queues.js MERGE_STAGES / RELEASE_STAGES id
  let url: String
  let bead: String?
}

struct HudAwaiting: Identifiable {
  var id: String { "\(origin.inst)/\(workspace)" }
  var origin = Origin()
  let workspace: String
  let count: Int
}

/// Everything the HUD draws for one daemon, parsed from /api/work and /api/queues — or for
/// every daemon at once, `Activity.combine`d.
struct Activity {
  var known = false
  var ok = false
  var at = Date()
  var workers: [HudWorker] = []
  var sessions: [HudSession] = []
  var next: [HudNext] = []
  var advocates: [HudAdvocate] = []
  var queued: [HudQueued] = []           // merge rows, and releases actually moving
  var awaiting: [HudAwaiting] = []       // merged, waiting for a release, by workspace
  var releases: [String: HudQueued] = [:]  // every release row by key, `live` and `merged` too — what the diff reads
  var live = 0
  var maxWorkers = 0
  var build: String?
  var inProgress = 0      // beads marked in_progress across the workspaces shown
  var machines = 1
  /// The last thing each running session did, by "inst#pid" — the transcript's last tool
  /// call, read only while the HUD is open.
  var lastAction: [String: String] = [:]

  var pipeline: Int { queued.count + awaiting.reduce(0) { $0 + $1.count } }
  /// What the icon's hammer counts: workers still running plus sessions busy this moment.
  var working: Int { workers.filter { !$0.ended }.count + sessions.filter { $0.busy }.count }

  static func parse(work: [String: Any]?, queues: [String: Any]?, previous: Activity?, origin: Origin = Origin()) -> Activity {
    var a = Activity()
    a.known = true
    guard let work, let rows = work["workspaces"] as? [[String: Any]] else {
      // Keep the last picture through one slow reply, marked stale by `ok`.
      var keep = previous ?? Activity()
      keep.known = true
      keep.ok = false
      return keep
    }
    a.ok = true
    a.lastAction = previous?.lastAction ?? [:]
    // Each session's status and when it last changed, by pid: a worker's own row says
    // busy/idle but not since when.
    var statusAt: [Int: Date] = [:]
    for row in rows {
      for s in row["sessions"] as? [[String: Any]] ?? [] {
        if let pid = s["pid"] as? Int, let t = isoDate(s["at"]) { statusAt[pid] = t }
      }
    }
    // What a worker said it is doing (lib/activity.js), by "workspace/bead".
    var phases: [String: (String?, String?)] = [:]
    for row in rows {
      let ws = row["name"] as? String ?? "?"
      for w in row["working"] as? [[String: Any]] ?? [] {
        guard let id = w["id"] as? String else { continue }
        let detail = (w["detail"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        phases["\(ws)/\(id)"] = (w["phase"] as? String, detail)
      }
    }
    var workerPids = Set<Int>()
    for adv in work["advocates"] as? [[String: Any]] ?? [] {
      let ws = adv["workspace"] as? String ?? "?"
      let wsWorkers = adv["workers"] as? [[String: Any]] ?? []
      for w in wsWorkers {
        let pid = w["pid"] as? Int
        if let pid { workerPids.insert(pid) }
        let bead = w["id"] as? String ?? "?"
        var hw = HudWorker(
          origin: origin, bead: bead, title: w["title"] as? String ?? "",
          workspace: ws, at: isoDate(w["at"]), attempt: w["attempt"] as? Int ?? 1,
          planning: w["planning"] as? Bool ?? false, ended: w["ended"] as? Bool ?? false,
          status: w["sessionStatus"] as? String, batch: (w["batch"] as? [Any])?.count ?? 0, pid: pid)
        hw.statusAt = pid.flatMap { statusAt[$0] }
        if let p = phases["\(ws)/\(bead)"] { hw.phase = p.0; hw.detail = p.1 }
        a.workers.append(hw)
      }
      let queue = adv["queue"] as? Int ?? 0
      for n in (adv["next"] as? [[String: Any]] ?? []).prefix(2) {
        a.next.append(HudNext(origin: origin, workspace: ws, bead: n["id"] as? String ?? "?",
                              title: n["title"] as? String ?? "", priority: n["priority"] as? Int))
      }
      let note = (adv["note"] as? String) ?? (adv["error"] as? String) ?? ""
      let paused = adv["paused"] as? Bool ?? false
      if !wsWorkers.isEmpty || queue > 0 || paused || adv["error"] as? String != nil {
        a.advocates.append(HudAdvocate(origin: origin, workspace: ws, note: note, queue: queue,
                                       workers: wsWorkers.count, paused: paused))
      }
    }
    for row in rows {
      let ws = row["name"] as? String ?? "?"
      a.inProgress += (row["counts"] as? [String: Any])?["inProgress"] as? Int ?? 0
      for s in row["sessions"] as? [[String: Any]] ?? [] {
        guard let pid = s["pid"] as? Int, !workerPids.contains(pid),
              let sid = s["sessionId"] as? String else { continue }
        a.sessions.append(HudSession(
          origin: origin, pid: pid, sessionId: sid, name: s["name"] as? String ?? "", workspace: ws,
          where_: s["where"] as? String ?? ws, bead: s["bead"] as? String,
          busy: (s["status"] as? String) == "busy", at: isoDate(s["at"])))
      }
    }
    // A worker the daemon has only just opened has no pid on its row yet, but its session is
    // already in the list, named for its bead. Claim it: one row, not a worker and a
    // session, and the worker gets the pid its log and last action are read by.
    for i in a.workers.indices where a.workers[i].pid == nil && !a.workers[i].ended {
      let w = a.workers[i]
      guard let j = a.sessions.firstIndex(where: { $0.workspace == w.workspace && ($0.name.contains(w.bead) || $0.where_.hasSuffix(w.bead.split(separator: "-").last.map { "-\($0)" } ?? w.bead)) }) else { continue }
      let s = a.sessions.remove(at: j)
      a.workers[i].pid = s.pid
      a.workers[i].statusAt = s.at
      if a.workers[i].status == nil { a.workers[i].status = s.busy ? "busy" : "idle" }
    }
    if let g = work["globals"] as? [String: Any] {
      a.live = g["live"] as? Int ?? a.workers.count
      a.maxWorkers = g["maxWorkers"] as? Int ?? 0
    }
    a.build = (work["router"] as? [String: Any])?["build"] as? String
    var awaiting: [String: Int] = [:]
    for repo in queues?["repos"] as? [[String: Any]] ?? [] {
      for kind in ["merge", "release"] {
        for q in repo[kind] as? [[String: Any]] ?? [] {
          let ws = q["workspace"] as? String ?? (repo["workspace"] as? String ?? "?")
          let row = HudQueued(
            origin: origin, kind: kind, workspace: ws,
            number: q["number"] as? Int, title: q["title"] as? String ?? "",
            stage: q["stageLabel"] as? String ?? (q["stage"] as? String ?? ""),
            stageId: q["stage"] as? String ?? "",
            url: q["url"] as? String ?? "", bead: q["bead"] as? String)
          if kind == "release" {
            a.releases[row.key] = row
            // lib/queues.js RELEASE_STAGES: `live` is finished, and `merged` is a pile that
            // waits for the settle window — a count per workspace says it in one line.
            if row.stageId == "live" { continue }
            if row.stageId == "merged" { awaiting[ws, default: 0] += 1; continue }
          }
          a.queued.append(row)
        }
      }
    }
    a.awaiting = awaiting.keys.sorted().map { HudAwaiting(origin: origin, workspace: $0, count: awaiting[$0]!) }
    a.sort()
    return a
  }

  /// Busy first then most recent; running workers first then oldest (the long-runners are
  /// the ones worth reading).
  mutating func sort() {
    sessions.sort { ($0.busy ? 0 : 1, -($0.at?.timeIntervalSince1970 ?? 0)) < ($1.busy ? 0 : 1, -($1.at?.timeIntervalSince1970 ?? 0)) }
    workers.sort { ($0.ended ? 1 : 0, $0.at ?? .distantPast) < ($1.ended ? 1 : 0, $1.at ?? .distantPast) }
  }

  /// Every daemon as one picture — the combined view.
  static func combine(_ list: [Activity]) -> Activity {
    let known = list.filter { $0.known }
    guard !known.isEmpty else { return Activity() }
    var a = Activity()
    a.known = true
    a.ok = known.allSatisfy { $0.ok }
    a.at = known.map { $0.at }.min() ?? Date()
    a.machines = known.count
    for x in known {
      a.workers += x.workers; a.sessions += x.sessions; a.next += x.next
      a.advocates += x.advocates; a.queued += x.queued; a.awaiting += x.awaiting
      a.live += x.live; a.maxWorkers += x.maxWorkers; a.inProgress += x.inProgress
      a.lastAction.merge(x.lastAction) { $1 }
    }
    a.sort()
    return a
  }

  /// The HUD as text — what BEADCAUSE_TRAY_DUMP prints, so it can be checked without a click.
  func lines(now: Date = Date()) -> [String] {
    guard known else { return ["activity: checking…"] }
    var out = ["activity: \(ok ? "" : "(stale) ")\(working) working · workers \(live)/\(maxWorkers) · \(inProgress) in progress"]
    for w in workers {
      let state = w.ended ? "ended" : w.planning ? "planning" : (w.status ?? "starting")
      let flag = w.concern(now: now).map { " ⚠ \($0)" } ?? ""
      out.append("  worker \(w.bead) [\(w.workspace)] \(state) \(ago(w.at, now: now))\(flag) — \(w.title)")
      if let pid = w.pid, let l = lastAction["\(w.origin.inst)#\(pid)"] { out.append("      ↳ \(l)") }
    }
    for s in sessions {
      out.append("  session \(s.busy ? "busy" : "idle") [\(s.where_)] \(s.bead.map { "\($0) " } ?? "")\(ago(s.at, now: now)) — \(s.name)")
    }
    for n in next { out.append("  next \(n.bead) [\(n.workspace)] — \(n.title)") }
    for a in advocates where !a.note.isEmpty { out.append("  advocate [\(a.workspace)] \(a.note)") }
    for q in queued { out.append("  \(q.kind) #\(q.number.map(String.init) ?? "?") [\(q.workspace)] \(q.stage) — \(q.title)") }
    for w in awaiting { out.append("  release [\(w.workspace)] \(w.count) merged, waiting for a release") }
    return out
  }
}

// MARK: notifications — what changed between two pictures of one daemon

/// One thing worth a notification. `path` is a page of the web app on `origin`; `url` an
/// outside link (a pull request). Either may be empty.
struct HudNote: Equatable {
  let title: String
  let body: String
  var path = ""
  var url = ""
  var origin = Origin()
}

/// lib/queues.js MERGE_STAGES that need a person, or at least a look.
let mergeTrouble: Set<String> = ["conflicts", "issues", "held"]

/// What moved between `old` and `new`, both of one daemon. Nothing when either picture is
/// stale or the old one is the first: a stale reply is not a change, and the first poll
/// after launch is a baseline, not a burst of everything already running.
func changes(from old: Activity, to new: Activity, now: Date = Date()) -> [HudNote] {
  guard old.known, old.ok, new.ok else { return [] }
  var out: [HudNote] = []
  let o = new.workers.first?.origin ?? old.workers.first?.origin ?? new.queued.first?.origin ?? old.queued.first?.origin ?? Origin()
  let beadPath = { (ws: String, id: String) -> String in
    let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
    return "/#" + ("\(ws)/\(id)".addingPercentEncoding(withAllowedCharacters: safe) ?? id)
  }
  let nowRunning = Dictionary(new.workers.filter { !$0.ended }.map { ("\($0.workspace)/\($0.bead)", $0) }, uniquingKeysWith: { a, _ in a })
  for w in old.workers where !w.ended {
    let key = "\(w.workspace)/\(w.bead)"
    if let n = nowRunning[key] {
      if n.attempt > w.attempt {
        out.append(HudNote(title: "Retrying \(w.bead) — attempt \(n.attempt)", body: w.title, path: beadPath(w.workspace, w.bead), origin: o))
      } else if let c = n.concern(now: now), w.concern(now: now) == nil, n.attempt < 2 {
        out.append(HudNote(title: "\(w.bead) may be stuck — \(c)", body: w.title, path: n.pid.map { "/session?pid=\($0)" } ?? beadPath(w.workspace, w.bead), origin: o))
      }
      continue
    }
    if let q = new.queued.first(where: { $0.kind == "merge" && $0.bead == w.bead }) {
      out.append(HudNote(title: "Delivered \(w.bead)\(q.number.map { " — #\($0)" } ?? "")", body: "\(w.title)\nIn the merge queue: \(q.stage)", url: q.url, origin: o))
    } else {
      out.append(HudNote(title: "Worker finished \(w.bead)", body: "\(w.title) (\(w.workspace))", path: beadPath(w.workspace, w.bead), origin: o))
    }
  }
  let newMerge = Dictionary(new.queued.filter { $0.kind == "merge" }.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
  for q in old.queued where q.kind == "merge" {
    let label = q.number.map { "#\($0)" } ?? (q.bead ?? "")
    if let n = newMerge[q.key] {
      if n.stageId != q.stageId, mergeTrouble.contains(n.stageId) {
        out.append(HudNote(title: "\(label) needs a look — \(n.stage)", body: "\(n.title) (\(n.workspace))", url: n.url, origin: o))
      }
    } else if new.releases[q.key] != nil {
      out.append(HudNote(title: "Merged \(label)", body: "\(q.title) (\(q.workspace))", url: q.url, origin: o))
    }
  }
  for (key, r) in new.releases where r.stageId == "live" {
    if let was = old.releases[key], was.stageId != "live" {
      out.append(HudNote(title: "Live: \(r.number.map { "#\($0)" } ?? "") \(r.workspace)", body: r.title, url: r.url, origin: o))
    }
  }
  return out
}

/// Posts HudNotes through UserNotifications when this is a bundled app that was allowed to,
/// and otherwise not at all. On macOS 27 an ad-hoc signed app never is — requestAuthorization
/// answers "Notifications are not allowed for this application" before any prompt, so the
/// icon never appears in System Settings to be turned on (bc-s8o5m). The fallback this used
/// to have, osascript's `display notification`, is credited to Script Editor, and a click on
/// one opened Script Editor. The web app posts these same notes now (public/desknotify.js,
/// Settings ▸ Notifications), and a click on one of those lands in beadcause.
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
  var open: (HudNote) -> Void = { _ in }
  private var granted = false
  private var pending: [String: HudNote] = [:]
  private var bundled: Bool { Bundle.main.bundleIdentifier != nil && Bundle.main.bundlePath.hasSuffix(".app") }

  func start() {
    guard bundled else { return }
    let c = UNUserNotificationCenter.current()
    c.delegate = self
    c.requestAuthorization(options: [.alert, .sound]) { ok, _ in
      DispatchQueue.main.async { self.granted = ok }
    }
  }

  func post(_ n: HudNote) {
    guard granted else { return }
    let id = UUID().uuidString
    pending[id] = n
    let content = UNMutableNotificationContent()
    content.title = n.title
    content.body = n.body
    content.threadIdentifier = n.origin.inst
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
  }

  func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                              withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list])
  }

  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                              withCompletionHandler done: @escaping () -> Void) {
    let id = r.notification.request.identifier
    DispatchQueue.main.async {
      if let n = self.pending.removeValue(forKey: id) { self.open(n) }
      done()
    }
  }
}

/// What the HUD view watches. The Tray owns it and writes to it on the main queue.
final class HudModel: ObservableObject {
  @Published var activity = Activity()
  @Published var title = "beadcause"
  @Published var up = false
  @Published var asking = 0
  @Published var endorse: Int? = nil
  @Published var local = true
  @Published var refreshing = false
  @Published var multi = false        // more than one daemon — the combined toggle is offered
  @Published var combined = false
  @Published var notify = true
  @Published var live = false         // a long poll is parked on the bus right now
}

/// What a click in the HUD does — closures into the Tray, so the view holds no state of its own.
struct HudActions {
  var openPath: (Origin?, String) -> Void = { _, _ in }   // nil: the daemon the icon follows
  var openBead: (Origin, String, String) -> Void = { _, _, _ in }
  var openURL: (String) -> Void = { _ in }
  var focus: (HudSession) -> Void = { _ in }
  var menu: () -> Void = {}
  var refresh: () -> Void = {}
  var toggleCombined: () -> Void = {}
  var toggleNotify: () -> Void = {}
}

/// A dot that breathes while the thing it marks is busy.
struct Pulse: View {
  let color: Color
  let active: Bool
  @State private var on = false
  var body: some View {
    ZStack {
      if active {
        Circle().fill(color.opacity(0.35)).frame(width: 14, height: 14)
          .scaleEffect(on ? 1.0 : 0.5).opacity(on ? 0 : 1)
          .animation(.easeOut(duration: 1.4).repeatForever(autoreverses: false), value: on)
      }
      Circle().fill(color).frame(width: 7, height: 7)
    }
    .frame(width: 14, height: 14)
    .onAppear { on = active }
    .onChange(of: active) { _, now in on = now }
  }
}

struct HudSection<Content: View>: View {
  let title: String
  let count: Int?
  @ViewBuilder let content: () -> Content
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        Text(title.uppercased()).font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
        if let count { Text("\(count)").font(.system(size: 10, weight: .semibold).monospacedDigit()).foregroundStyle(.tertiary) }
        Spacer()
      }
      content()
    }
  }
}

/// A clickable row with a hover wash, the way a menu row behaves.
struct HudRow<Content: View>: View {
  let help: String
  var tint: Color? = nil
  let action: () -> Void
  @ViewBuilder let content: () -> Content
  @State private var hover = false
  var body: some View {
    // A tap gesture rather than a Button: a plain-styled Button is an AppKit control the
    // snapshot renderer cannot draw, and a row needs nothing a Button adds.
    content()
      .padding(.vertical, 4).padding(.horizontal, 6)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(RoundedRectangle(cornerRadius: 6).fill(hover ? Color.primary.opacity(0.08) : (tint?.opacity(0.12) ?? .clear)))
      .contentShape(Rectangle())
      .onTapGesture(perform: action)
      .onHover { hover = $0 }
      .help(help)
  }
}

/// A word that is also a link — drawn as text, so the snapshot renderer can draw it too.
struct LinkText: View {
  let label: String
  let action: () -> Void
  @State private var hover = false
  var body: some View {
    Text(label).font(.caption).foregroundStyle(Color.accentColor).underline(hover)
      .onTapGesture(perform: action).onHover { hover = $0 }
  }
}

/// The host a row came from, shown only in the combined view.
struct HostChip: View {
  let host: String
  var body: some View {
    Text(host.split(separator: "-").last.map(String.init) ?? host)
      .font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
      .padding(.horizontal, 4).padding(.vertical, 1)
      .background(Capsule().strokeBorder(Color.secondary.opacity(0.5)))
  }
}

struct Stat: View {
  let value: String
  let label: String
  let tint: Color
  var body: some View {
    VStack(spacing: 1) {
      Text(value).font(.system(size: 17, weight: .semibold).monospacedDigit()).foregroundStyle(tint)
      Text(label).font(.system(size: 10)).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 6)
    .background(RoundedRectangle(cornerRadius: 8).fill(Color.primary.opacity(0.05)))
  }
}

struct HudView: View {
  @ObservedObject var model: HudModel
  let actions: HudActions
  var snapshot = false        // BEADCAUSE_TRAY_HUD_PNG: no ScrollView, which renders blank
  @State private var showIdle = false

  var body: some View {
    // Re-render every second so the "12m" tails tick without a poll.
    TimelineView(.periodic(from: .now, by: 1)) { ctx in
      content(now: ctx.date)
    }
    .frame(width: 420)
  }

  private func chip(_ o: Origin) -> some View {
    Group { if model.combined { HostChip(host: o.host) } }
  }

  private func content(now: Date) -> some View {
    let a = model.activity
    let busy = a.sessions.filter { $0.busy }
    let idle = a.sessions.filter { !$0.busy }
    let running = a.workers.filter { !$0.ended }
    return VStack(alignment: .leading, spacing: 10) {
      header(a, now: now)
      HStack(spacing: 6) {
        Stat(value: "\(a.working)", label: "working", tint: a.working > 0 ? .green : .secondary)
        Stat(value: "\(model.asking)", label: "asking you", tint: model.asking > 0 ? .orange : .secondary)
        Stat(value: model.endorse.map(String.init) ?? "–", label: "to endorse", tint: (model.endorse ?? 0) > 0 ? .purple : .secondary)
        Stat(value: "\(a.pipeline)", label: "merge/release", tint: a.pipeline == 0 ? .secondary : .blue)
      }
      scroller {
        VStack(alignment: .leading, spacing: 12) {
          if !model.up && a.known {
            Text("The daemon is not answering.").foregroundStyle(.red).font(.callout)
          }
          HudSection(title: "Workers", count: a.workers.isEmpty ? nil : running.count) {
            if a.workers.isEmpty {
              Text(a.known ? "No advocate workers running." : "Checking…").font(.callout).foregroundStyle(.secondary).padding(.horizontal, 6)
            }
            ForEach(a.workers) { w in workerRow(w, a, now: now) }
          }
          HudSection(title: "Sessions", count: busy.isEmpty ? nil : busy.count) {
            if busy.isEmpty {
              Text("Nothing busy right now.").font(.callout).foregroundStyle(.secondary).padding(.horizontal, 6)
            }
            ForEach(busy) { s in sessionRow(s, a, now: now) }
            if !idle.isEmpty {
              LinkText(label: showIdle ? "Hide \(idle.count) idle" : "\(idle.count) idle session\(idle.count == 1 ? "" : "s")…") { showIdle.toggle() }
                .padding(.horizontal, 6)
              if showIdle { ForEach(idle) { s in sessionRow(s, a, now: now) } }
            }
          }
          if !a.next.isEmpty || !a.advocates.isEmpty {
            HudSection(title: "Up next", count: nil) {
              ForEach(a.advocates) { adv in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                  Image(systemName: adv.paused ? "pause.circle" : adv.workers > 0 ? "bolt.circle" : "hourglass")
                    .foregroundStyle(adv.paused ? .orange : .secondary).font(.caption)
                  chip(adv.origin)
                  Text(adv.workspace).font(.caption.weight(.semibold))
                  Text(adv.note.isEmpty ? "\(adv.queue) queued" : adv.note).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }.padding(.horizontal, 6)
              }
              ForEach(a.next) { n in
                HudRow(help: "Open \(n.bead)", action: { actions.openBead(n.origin, n.workspace, n.bead) }) {
                  HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(n.priority.map { "P\($0)" } ?? "  ").font(.caption2.monospaced()).foregroundStyle(.tertiary)
                    Text(n.bead).font(.caption.monospaced()).foregroundStyle(.secondary)
                    Text(n.title).font(.callout).lineLimit(1)
                  }
                }
              }
            }
          }
          if a.pipeline > 0 {
            HudSection(title: "Merge & release", count: a.pipeline) {
              ForEach(a.awaiting) { w in
                HudRow(help: "The release queue", action: { actions.openPath(w.origin, "/prs") }) {
                  HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "shippingbox").font(.caption).foregroundStyle(.secondary)
                    chip(w.origin)
                    Text(w.workspace).font(.caption.weight(.semibold))
                    Text("\(w.count) merged, waiting for a release").font(.caption).foregroundStyle(.secondary)
                  }
                }
              }
              ForEach(a.queued) { q in
                let trouble = q.kind == "merge" && mergeTrouble.contains(q.stageId)
                HudRow(help: q.url.isEmpty ? q.stage : "Open the pull request", tint: trouble ? .orange : nil,
                       action: { q.url.isEmpty ? actions.openPath(q.origin, "/prs") : actions.openURL(q.url) }) {
                  HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: q.kind == "merge" ? "arrow.triangle.merge" : "shippingbox").font(.caption)
                      .foregroundStyle(trouble ? .orange : .blue)
                    Text(q.number.map { "#\($0)" } ?? "").font(.caption.monospaced()).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 1) {
                      Text(q.title.isEmpty ? (q.bead ?? "") : q.title).font(.callout).lineLimit(1)
                      HStack(spacing: 4) {
                        chip(q.origin)
                        Text("\(q.workspace) · \(q.stage)").font(.caption).foregroundStyle(trouble ? .orange : .secondary)
                      }
                    }
                  }
                }
              }
            }
          }
        }
        .padding(.bottom, 4)
      }
      Divider()
      footer
    }
    .padding(12)
  }

  @ViewBuilder private func scroller<C: View>(@ViewBuilder _ c: () -> C) -> some View {
    if snapshot { c() } else { ScrollView(.vertical) { c() }.frame(maxHeight: 460) }
  }

  private func header(_ a: Activity, now: Date) -> some View {
    HStack(spacing: 8) {
      Pulse(color: !model.up ? .red : a.working > 0 ? .green : .gray, active: model.up && a.working > 0)
      VStack(alignment: .leading, spacing: 1) {
        Text(model.combined ? "beadcause — every machine" : model.title).font(.headline)
        Text(subtitle(a, now: now)).font(.caption).foregroundStyle(.secondary)
      }
      Spacer()
      if model.multi {
        Image(systemName: model.combined ? "square.stack.3d.up.fill" : "square.stack.3d.up")
          .foregroundStyle(model.combined ? Color.accentColor : .secondary)
          .onTapGesture(perform: actions.toggleCombined)
          .help(model.combined ? "Show only the daemon the icon follows" : "Show every machine in one list")
      }
      Image(systemName: model.notify ? "bell.fill" : "bell.slash")
        .foregroundStyle(model.notify ? Color.accentColor : .secondary)
        .onTapGesture(perform: actions.toggleNotify)
        .help(model.notify ? "Notifications on — workers finishing, merges, releases going live" : "Notifications off")
      Image(systemName: "arrow.clockwise").foregroundStyle(.secondary)
        .rotationEffect(.degrees(model.refreshing ? 180 : 0))
        .animation(.easeInOut(duration: 0.4), value: model.refreshing)
        .onTapGesture(perform: actions.refresh)
        .help("Refresh now")
      Image(systemName: "ellipsis.circle").foregroundStyle(.secondary)
        .onTapGesture(perform: actions.menu)
        .help("The full menu — daemons, live sessions, advocates, start/stop")
    }
  }

  private func subtitle(_ a: Activity, now: Date) -> String {
    if !a.known { return "checking…" }
    var parts: [String] = []
    if a.machines > 1 { parts.append("\(a.machines) machines") }
    if a.maxWorkers > 0 { parts.append("workers \(a.live)/\(a.maxWorkers)") }
    parts.append("\(a.inProgress) in progress")
    if let b = a.build { parts.append("build \(b.prefix(7))") }
    parts.append(!a.ok ? "stale since \(ago(a.at, now: now))" : model.live ? "live" : "updated \(ago(a.at, now: now))")
    return parts.joined(separator: " · ")
  }

  private func workerRow(_ w: HudWorker, _ a: Activity, now: Date) -> some View {
    let busy = w.status == "busy" && !w.ended
    let concern = w.concern(now: now)
    let color: Color = w.ended ? .gray : concern != nil ? .orange : busy ? .green : w.status == "idle" ? .yellow : .blue
    let last = w.pid.flatMap { a.lastAction["\(w.origin.inst)#\($0)"] }
    return HudRow(help: "Open \(w.bead)", tint: concern != nil ? .orange : nil, action: { actions.openBead(w.origin, w.workspace, w.bead) }) {
      HStack(alignment: .top, spacing: 6) {
        Pulse(color: color, active: busy).padding(.top, 1)
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 6) {
            Text(w.bead).font(.caption.monospaced().weight(.semibold))
            chip(w.origin)
            if let concern {
              Label(concern, systemImage: "exclamationmark.triangle.fill").font(.caption2).foregroundStyle(.orange)
            }
            Spacer()
            if let pid = w.pid {
              LinkText(label: "log") { actions.openPath(w.origin, "/session?pid=\(pid)") }
            }
            Text(ago(w.at, now: now)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
          }
          Text(w.title).font(.callout).lineLimit(2)
          Text(workerTail(w)).font(.caption).foregroundStyle(.secondary)
          if let last {
            Text(last).font(.caption2.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
          }
        }
      }
    }
  }

  private func workerTail(_ w: HudWorker) -> String {
    var t = [w.workspace]
    t.append(w.ended ? "ended" : w.planning ? "planning" : (w.status ?? "starting"))
    if let p = w.phase, !w.ended { t.append(p + (w.detail.map { ": \($0)" } ?? "")) }
    if w.attempt > 1 { t.append("attempt \(w.attempt)") }
    if w.batch > 0 { t.append("+\(w.batch) batched") }
    return t.joined(separator: " · ")
  }

  private func sessionRow(_ s: HudSession, _ a: Activity, now: Date) -> some View {
    let last = a.lastAction["\(s.origin.inst)#\(s.pid)"]
    return HudRow(help: s.origin.inst == "local" ? "Bring its window to the front" : "Open an iTerm window attached to it",
           action: { actions.focus(s) }) {
      HStack(alignment: .top, spacing: 6) {
        Pulse(color: s.busy ? .green : .gray, active: s.busy).padding(.top, 1)
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 6) {
            Text(s.name.isEmpty ? String(s.sessionId.prefix(8)) : s.name).font(.callout).lineLimit(1)
            chip(s.origin)
            Spacer()
            Text(ago(s.at, now: now)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
          }
          Text([s.where_, s.bead].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
          if s.busy, let last {
            Text(last).font(.caption2.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
          }
        }
      }
    }
  }

  private var footer: some View {
    HStack(spacing: 14) {
      LinkText(label: "Inbox") { actions.openPath(nil, "/") }
      LinkText(label: "Advocates") { actions.openPath(nil, "/monitor") }
      LinkText(label: "Endorse") { actions.openPath(nil, "/endorse") }
      LinkText(label: "Merge queue") { actions.openPath(nil, "/prs") }
      Spacer()
    }
  }
}

/// The last thing a transcript shows a session doing, from /api/session-log's `lines`: its
/// last tool call (`  > Bash npm test`), else its last "✻ thinking". Nil when neither.
func lastAction(_ lines: [String]) -> String? {
  for l in lines.reversed() {
    let t = l.trimmingCharacters(in: .whitespaces)
    if t.hasPrefix("> ") { return String(t.dropFirst(2)) }
    if t.hasPrefix("✻") { return t }
  }
  return nil
}

// MARK: self-test — BEADCAUSE_TRAY_SELFTEST=1 runs the pure parts and exits

func selfTest() -> Int32 {
  var failed = 0
  func check(_ name: String, _ ok: Bool) {
    print("\(ok ? "  ✓" : "  ✗") \(name)")
    if !ok { failed += 1 }
  }
  let iso = ISO8601DateFormatter()
  let now = Date()
  let t = { (mins: Double) in iso.string(from: now.addingTimeInterval(-mins * 60)) }
  func work(_ workers: [[String: Any]], sessions: [[String: Any]] = []) -> [String: Any] {
    ["workspaces": [["name": "bc", "sessions": sessions, "working": [["id": "bc-1", "phase": "building", "detail": "npm test"]], "counts": ["inProgress": 2]]],
     "advocates": [["workspace": "bc", "workers": workers, "queue": 0, "next": []]],
     "globals": ["live": workers.count, "maxWorkers": 30]]
  }
  func queues(merge: [[String: Any]] = [], release: [[String: Any]] = []) -> [String: Any] {
    ["repos": [["workspace": "bc", "merge": merge, "release": release]]]
  }
  let w1: [String: Any] = ["id": "bc-1", "title": "One", "at": t(5), "attempt": 1, "sessionStatus": "busy", "pid": 11]
  let base = Activity.parse(work: work([w1]), queues: queues(), previous: nil)
  check("a worker parses with its phase", base.workers.first?.phase == "building" && base.workers.first?.detail == "npm test")
  check("the first picture notifies nothing", changes(from: Activity(), to: base).isEmpty)
  let stale = Activity.parse(work: nil, queues: nil, previous: base)
  check("a failed poll keeps the last picture, marked stale", !stale.ok && stale.workers.count == 1)
  check("and a stale picture notifies nothing", changes(from: base, to: stale).isEmpty)

  let gone = Activity.parse(work: work([]), queues: queues(), previous: base)
  let n1 = changes(from: base, to: gone)
  check("a worker that leaves is announced as finished", n1.count == 1 && n1[0].title == "Worker finished bc-1")
  let delivered = Activity.parse(work: work([]), queues: queues(merge: [["bead": "bc-1", "number": 7, "stage": "queued", "stageLabel": "Queued", "title": "One", "url": "u"]]), previous: base)
  let n2 = changes(from: base, to: delivered)
  check("one that lands in the merge queue is announced as delivered", n2.count == 1 && n2[0].title == "Delivered bc-1 — #7" && n2[0].url == "u")

  var w2 = w1; w2["attempt"] = 2
  let retry = Activity.parse(work: work([w2]), queues: queues(), previous: base)
  check("a new attempt is announced", changes(from: base, to: retry).first?.title == "Retrying bc-1 — attempt 2")
  check("attempt 2 is a concern", retry.workers.first?.concern(now: now) == "attempt 2")

  var idle = w1; idle["sessionStatus"] = "idle"
  let idleWork = work([idle], sessions: [["pid": 11, "sessionId": "s", "status": "idle", "at": t(12)]])
  let idleAct = Activity.parse(work: idleWork, queues: queues(), previous: base)
  check("idle 12m is a concern, timed from the session's own change", idleAct.workers.first?.concern(now: now) == "idle 12m")
  check("and it is announced once, as it crosses", changes(from: base, to: idleAct).first?.title.hasPrefix("bc-1 may be stuck") == true
        && changes(from: idleAct, to: idleAct).isEmpty)
  check("a worker's own session is not listed again as a session", idleAct.sessions.isEmpty)
  var long = w1; long["at"] = t(50)
  check("running 50m is a concern", Activity.parse(work: work([long]), queues: queues(), previous: nil).workers.first?.concern(now: now) == "running 50m")

  let inQ = Activity.parse(work: work([]), queues: queues(merge: [["number": 9, "stage": "gate", "stageLabel": "Checks", "title": "Nine"]]), previous: nil)
  let conflict = Activity.parse(work: work([]), queues: queues(merge: [["number": 9, "stage": "conflicts", "stageLabel": "Conflicts", "title": "Nine"]]), previous: nil)
  check("a merge going into conflicts is announced", changes(from: inQ, to: conflict).first?.title == "#9 needs a look — Conflicts")
  let merged = Activity.parse(work: work([]), queues: queues(release: [["number": 9, "stage": "merged", "stageLabel": "Merged", "title": "Nine"]]), previous: nil)
  check("one that moves to the release queue is announced as merged", changes(from: inQ, to: merged).first?.title == "Merged #9")
  check("merged releases fold into a count", merged.awaiting.first?.count == 1 && merged.queued.isEmpty)
  let isLive = Activity.parse(work: work([]), queues: queues(release: [["number": 9, "stage": "live", "stageLabel": "Live", "title": "Nine"]]), previous: nil)
  check("and going live is announced", changes(from: merged, to: isLive).first?.title == "Live: #9 bc")
  check("a live release is not listed", isLive.queued.isEmpty && isLive.awaiting.isEmpty)
  check("a merge that just vanished (closed) says nothing", changes(from: inQ, to: Activity.parse(work: work([]), queues: queues(), previous: nil)).isEmpty)

  let other = Activity.parse(work: work([w1]), queues: queues(), previous: nil, origin: Origin(inst: "http://studio", host: "neo-studio"))
  let both = Activity.combine([base, other])
  check("combined: both machines' workers, counts summed", both.workers.count == 2 && both.machines == 2 && both.maxWorkers == 60 && Set(both.workers.map { $0.id }).count == 2)

  var fresh = w1; fresh["pid"] = nil; fresh["sessionStatus"] = nil
  let opening = Activity.parse(work: work([fresh], sessions: [["pid": 42, "sessionId": "s42", "name": "bc - bc-1 handoff", "status": "busy", "at": t(0.2)],
                                                            ["pid": 43, "sessionId": "s43", "name": "someone else", "status": "busy", "at": t(1)]]),
                               queues: queues(), previous: nil)
  check("a just-opened worker claims its session by bead: one row, with the pid",
        opening.workers.first?.pid == 42 && opening.workers.first?.status == "busy" && opening.sessions.map { $0.pid } == [43])
  check("last action: the last tool call", lastAction(["x", "  > Bash npm test", "    output…"]) == "Bash npm test")
  check("last action: else thinking", lastAction(["✻ thinking", "text"]) == "✻ thinking")
  print(failed == 0 ? "self-test: all good" : "self-test: \(failed) failed")
  return failed == 0 ? 0 : 1
}

final class Tray: NSObject, NSApplicationDelegate, NSMenuDelegate {
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private var instances: [Instance] = Config.load().instances
  private var snaps: [String: Snapshot] = [:]     // by Instance.id
  private var busy: String?        // "Restarting the daemon…" while a service.mjs runs
  private var polling = false
  private var timer: Timer?
  private let launchedFrom = Env.root.isEmpty ? nil : modified(Env.source)

  // The HUD (bc-4jcpe): its model, the popover it lives in, and the faster poll that runs
  // only while it is open.
  private let menu = NSMenu()
  private let hud = HudModel()
  private let popover = NSPopover()
  private var acts: [String: Activity] = [:]      // by Instance.id
  private var endorse: [String: Int] = [:]        // unendorsed beads, by Instance.id
  private var actPolling = Set<String>()          // Instance ids with an activity fetch in flight
  private var actSoon = Set<String>()             // ids with a bus-woken refresh scheduled
  private var longPolls = Set<String>()           // ids with a /api/poll loop running
  private var parked = Set<String>()              // ids whose long poll is parked right now
  private var hudTimer: Timer?
  private let notifier = Notifier()

  private static let combinedKey = "hudCombined"
  private static let notifyKey = "hudNotify"
  private var combined: Bool {
    get { multi && UserDefaults.standard.bool(forKey: Tray.combinedKey) }
    set { UserDefaults.standard.set(newValue, forKey: Tray.combinedKey) }
  }
  private var notifyOn: Bool {
    get { UserDefaults.standard.object(forKey: Tray.notifyKey) as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: Tray.notifyKey) }
  }
  /// The daemons the HUD and the icon's hammer are about: the followed one, or all of them.
  private var shown: [Instance] { combined ? instances : [selected] }
  private func instance(_ o: Origin?) -> Instance { o.flatMap { o in instances.first { $0.id == o.inst } } ?? selected }
  private func origin(_ i: Instance) -> Origin { Origin(inst: i.id, host: i.label) }

  /// Which daemon the icon follows. Remembered by id; a remote that has since left
  /// config.json falls back to this Mac rather than to nothing.
  private static let selectedKey = "selectedInstance"
  private var selectedId: String = UserDefaults.standard.string(forKey: Tray.selectedKey) ?? "local"
  private var selected: Instance { instances.first { $0.id == selectedId } ?? instances[0] }
  private var snap: Snapshot { snaps[selected.id] ?? Snapshot() }
  private var multi: Bool { instances.count > 1 }

  func applicationDidFinishLaunching(_ note: Notification) {
    menu.delegate = self
    menu.autoenablesItems = false
    // No `item.menu`: a status item with a menu opens it on every click. The button's own
    // action decides — left click the HUD, right click (or ⌃/⌥) the menu.
    if let button = item.button {
      button.target = self
      button.action = #selector(clicked(_:))
      button.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }
    var hooks = HudActions()
    hooks.openPath = { [weak self] o, p in self?.closeHud(); self?.open(o, p) }
    hooks.openBead = { [weak self] o, ws, id in self?.closeHud(); self?.openBead(o, ws, id) }
    hooks.openURL = { [weak self] u in self?.closeHud(); self?.run("/usr/bin/open", [u]) }
    hooks.focus = { [weak self] s in
      // This Mac's session: raise its window. A remote one: this Mac's daemon opens an
      // iTerm window attached to it — the same two doors as the Live sessions menu.
      if s.origin.inst == "local" {
        self?.post("/api/session-focus", ["pid": s.pid, "action": "raise"])
      } else {
        self?.post("/api/remote-attach", ["url": s.origin.inst, "sessionId": s.sessionId])
      }
    }
    hooks.menu = { [weak self] in self?.showMenu() }
    hooks.refresh = { [weak self] in self?.refreshVisible(); self?.refresh() }
    hooks.toggleCombined = { [weak self] in self?.toggleCombined() }
    hooks.toggleNotify = { [weak self] in self?.toggleNotify() }
    notifier.open = { [weak self] n in
      guard let self else { return }
      if !n.url.isEmpty { self.run("/usr/bin/open", [n.url]) } else if !n.path.isEmpty { self.open(n.origin, n.path) }
    }
    if !Env.dump { notifier.start() }
    popover.behavior = .transient
    popover.animates = true
    popover.contentViewController = NSHostingController(rootView: HudView(model: hud, actions: hooks))
    render()
    refresh()
    timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in self?.refresh() }
  }

  // MARK: polling

  private func get(_ inst: Instance, _ path: String, timeout: TimeInterval, _ done: @escaping ([String: Any]?) -> Void) {
    guard let url = URL(string: inst.base + path) else { return done(nil) }
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
    if !inst.token.isEmpty { req.setValue(inst.token, forHTTPHeaderField: "x-beadcause-token") }
    URLSession.shared.dataTask(with: req) { data, _, _ in
      let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
      done(obj)
    }.resume()
  }

  func refresh() {
    if let then = launchedFrom, let now = modified(Env.source), now != then { exit(sourceChanged) }
    if polling { return }
    polling = true
    let list = Config.load().instances
    let outer = DispatchGroup()
    var fresh: [String: Snapshot] = [:]
    for inst in list {
      // A remote is across the tailnet; give it longer before calling it down.
      let slack: TimeInterval = inst.local ? 0 : 5
      let group = DispatchGroup()
      var health: [String: Any]?, spaces: [String: Any]?, questions: [String: Any]?, live: [String: Any]?
      outer.enter()
      group.enter(); get(inst, "/api/health", timeout: 5 + slack) { health = $0; group.leave() }
      group.enter(); get(inst, "/api/spaces", timeout: 10 + slack) { spaces = $0; group.leave() }
      group.enter(); get(inst, "/api/questions", timeout: 12 + slack) { questions = $0; group.leave() }
      group.enter(); get(inst, "/api/live-sessions", timeout: 10 + slack) { live = $0; group.leave() }
      // The HUD's payload, for every daemon: the notifications are about all of them, and
      // the combined view shows all of them. The bus-woken refreshes keep it current
      // between these; this is the floor.
      var work: [String: Any]?, queues: [String: Any]?, unendorsed: [String: Any]?
      group.enter(); get(inst, "/api/work", timeout: 15 + slack) { work = $0; group.leave() }
      group.enter(); get(inst, "/api/queues", timeout: 10 + slack) { queues = $0; group.leave() }
      group.enter(); get(inst, "/api/unendorsed", timeout: 10 + slack) { unendorsed = $0; group.leave() }
      group.notify(queue: .main) { [weak self] in
        defer { outer.leave() }
        guard let self else { return }
        let last = self.snaps[inst.id] ?? Snapshot()
        var s = Snapshot()
        s.known = true
        // Any answer means it is up — statusline.sh's rule: on a busy machine /api/health
        // can miss its window while the others come back, and one slow reply is not an outage.
        s.up = (health?["ok"] as? Bool) == true || spaces?["spaces"] != nil || questions?["summary"] != nil
        if let list = spaces?["spaces"] as? [[String: Any]] {
          s.spaces = list.map {
            Space(name: $0["name"] as? String ?? "?", count: $0["count"] as? Int ?? 0,
                  quiet: $0["quiet"] as? Bool ?? false, muted: $0["muted"] as? Bool ?? false,
                workspaces: $0["workspaces"] as? [String] ?? [])
          }
        } else if s.up {
          s.spaces = last.spaces   // keep the last counts through one slow reply
        }
        // Per-workspace counts are /api/questions' rows grouped by workspace — the same
        // rows a space's own count is summed from, so the two add up.
        if let rows = questions?["questions"] as? [[String: Any]] {
          for r in rows { if let w = r["workspace"] as? String { s.byWorkspace[w, default: 0] += 1 } }
          // And each space's total from those same rows. /api/spaces' `count` is a
          // snapshot of an earlier sweep that nothing in the web app draws (lib/server.js
          // says as much) and was seen 15 off the inbox; recounting here is what makes a
          // space row equal the workspace rows under it, and the icon equal the inbox.
          s.spaces = s.spaces.map { sp in
            Space(name: sp.name, count: sp.workspaces.reduce(0) { $0 + (s.byWorkspace[$1] ?? 0) },
                  quiet: sp.quiet, muted: sp.muted, workspaces: sp.workspaces)
          }
        } else if s.up {
          s.byWorkspace = last.byWorkspace
        }
        s.sessions = (questions?["summary"] as? [String: Any])?["sessions"] as? Int ?? (s.up ? last.sessions : nil)
        if let rows = live?["rows"] as? [[String: Any]] {
          s.live = rows.compactMap(Live.init)
        } else if s.up {
          s.live = last.live
        }
        fresh[inst.id] = s
        self.ingest(inst, work: work, queues: queues)
        if let n = (unendorsed?["beads"] as? [Any])?.count { self.endorse[inst.id] = n }
      }
    }
    outer.notify(queue: .main) { [weak self] in
      guard let self else { return }
      self.instances = list
      self.snaps = fresh
      self.polling = false
      if !Env.dump { for inst in list { self.longPoll(inst) } }
      self.render()
      self.publish()
      if Env.dump {
        // The dump shows each running session's last action too, as an open HUD would.
        let g = DispatchGroup()
        for inst in list { g.enter(); self.peekTranscripts(inst) { g.leave() } }
        g.notify(queue: .main) { self.dumpAndExit() }
      }
    }
  }

  private func dumpAndExit() {
    print("title: \(item.button?.attributedTitle.string ?? "")")
    print("tooltip: \(item.button?.toolTip ?? "")")
    let m = NSMenu()
    menuNeedsUpdate(m)
    for i in m.items {
      if i.isSeparatorItem { print("---"); continue }
      let pad = String(repeating: "  ", count: i.indentationLevel)
      let path = (i.representedObject as? String).map { "  → \($0)" } ?? ""
      let key = i.keyEquivalent.isEmpty ? "" : "  [⌘\(i.keyEquivalent)]"
      print("\(i.state == .on ? "✓" : " ") \(pad)\(i.title)\(i.isEnabled ? "" : "  (disabled)")\(key)\(i.action == #selector(openPage(_:)) ? path : "")")
      for sub in i.submenu?.items ?? [] {
        print("      › \(sub.title)\(sub.isEnabled ? "" : "  (disabled)")")
      }
    }
    for inst in instances {
      print("=== HUD: \(inst.label)")
      for l in (acts[inst.id] ?? Activity()).lines() { print(l) }
    }
    // Called from a group.notify on the main queue, so the renderer's actor is ours.
    if let png = Env.vars["BEADCAUSE_TRAY_HUD_PNG"], !png.isEmpty { MainActor.assumeIsolated {
      let view = HudView(model: hud, actions: HudActions(), snapshot: true)
        .background(Color(nsColor: .windowBackgroundColor))
      let r = ImageRenderer(content: view)
      r.scale = 2
      if let img = r.nsImage, let tiff = img.tiffRepresentation,
         let data = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
        try? data.write(to: URL(fileURLWithPath: png))
        print("hud png: \(png)")
      }
    } }
    exit(0)
  }

  // MARK: the HUD

  @objc private func clicked(_ sender: NSStatusBarButton) {
    let e = NSApp.currentEvent
    let alt = e?.modifierFlags.contains(.control) == true || e?.modifierFlags.contains(.option) == true
    if e?.type == .rightMouseUp || alt { showMenu() } else { toggleHud() }
  }

  private func toggleHud() {
    guard let button = item.button else { return }
    if popover.isShown { closeHud(); return }
    publish()
    // A transient popover closes on a click elsewhere only while this app is active.
    NSApp.activate(ignoringOtherApps: true)
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    refreshVisible()
    hudTimer?.invalidate()
    hudTimer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in
      guard let self else { return }
      // Stop the fast poll the moment the popover has gone, however it went.
      if !self.popover.isShown { self.hudTimer?.invalidate(); self.hudTimer = nil; return }
      self.refreshVisible()
    }
  }

  private func closeHud() {
    popover.performClose(nil)
    hudTimer?.invalidate()
    hudTimer = nil
  }

  /// The menu, shown from a button that has no `menu` of its own: attach it for one click.
  private func showMenu() {
    closeHud()
    item.menu = menu
    item.button?.performClick(nil)
  }

  func menuDidClose(_ menu: NSMenu) {
    // Detach it again, or the next left click would open the menu rather than the HUD.
    DispatchQueue.main.async { [weak self] in self?.item.menu = nil }
  }

  /// One daemon's activity, now: /api/work and /api/queues, and — while the HUD is open and
  /// shows it — the transcript tail of each running session, for its last action.
  private func refreshActivity(_ inst: Instance) {
    if actPolling.contains(inst.id) { return }
    actPolling.insert(inst.id)
    if shown.contains(where: { $0.id == inst.id }) { hud.refreshing = true }
    let slack: TimeInterval = inst.local ? 0 : 5
    let group = DispatchGroup()
    var work: [String: Any]?, queues: [String: Any]?
    group.enter(); get(inst, "/api/work", timeout: 15 + slack) { work = $0; group.leave() }
    group.enter(); get(inst, "/api/queues", timeout: 10 + slack) { queues = $0; group.leave() }
    group.notify(queue: .main) { [weak self] in
      guard let self else { return }
      self.actPolling.remove(inst.id)
      self.hud.refreshing = !self.actPolling.isEmpty
      self.ingest(inst, work: work, queues: queues)
      if self.popover.isShown && self.shown.contains(where: { $0.id == inst.id }) { self.peekTranscripts(inst) }
    }
  }

  private func refreshVisible() { for inst in shown { refreshActivity(inst) } }

  /// Parse, diff against the last picture, notify what moved, keep it, redraw.
  private func ingest(_ inst: Instance, work: [String: Any]?, queues: [String: Any]?) {
    let old = acts[inst.id] ?? Activity()
    let new = Activity.parse(work: work, queues: queues, previous: acts[inst.id], origin: origin(inst))
    acts[inst.id] = new
    if notifyOn && !Env.dump {
      for n in changes(from: old, to: new) {
        var n = n
        n = HudNote(title: multi ? "\(n.title) · \(inst.label)" : n.title, body: n.body, path: n.path, url: n.url, origin: origin(inst))
        notifier.post(n)
      }
    }
    render()
    publish()
  }

  /// The last tool call of each running worker and busy session, at most ten of them.
  private func peekTranscripts(_ inst: Instance, done: @escaping () -> Void = {}) {
    guard let a = acts[inst.id], a.ok else { return done() }
    let pids = Array((a.workers.filter { !$0.ended }.compactMap { $0.pid } + a.sessions.filter { $0.busy }.map { $0.pid }).prefix(10))
    guard !pids.isEmpty else { return done() }
    let group = DispatchGroup()
    var found: [Int: String] = [:]
    let lock = NSLock()
    for pid in pids {
      group.enter()
      get(inst, "/api/session-log?pid=\(pid)&peek=1", timeout: 8) { obj in
        if let lines = obj?["lines"] as? [String], let l = lastAction(lines) {
          lock.lock(); found[pid] = l; lock.unlock()
        }
        group.leave()
      }
    }
    group.notify(queue: .main) { [weak self] in
      defer { done() }
      guard let self, var a = self.acts[inst.id] else { return }
      for (pid, l) in found { a.lastAction["\(inst.id)#\(pid)"] = l }
      self.acts[inst.id] = a
      self.publish()
    }
  }

  /// A long poll on the daemon's bus: any event that is not presence refreshes that
  /// daemon's activity within a second. A loop per daemon; it ends when the daemon leaves
  /// config.json, and backs off 15s after a failure so a daemon that is down costs nothing.
  private func longPoll(_ inst: Instance, since: Int? = nil) {
    if since == nil {
      guard !longPolls.contains(inst.id) else { return }
      longPolls.insert(inst.id)
    }
    guard instances.contains(where: { $0.id == inst.id }) else { longPolls.remove(inst.id); return }
    let path = "/api/poll?want=presence&wait=25" + (since.map { "&since=\($0)" } ?? "")
    if since != nil { parked.insert(inst.id) }
    hud.live = !parked.isDisjoint(with: Set(shown.map { $0.id }))
    get(inst, path, timeout: 40 + (inst.local ? 0 : 10)) { [weak self] obj in
      DispatchQueue.main.async {
        guard let self else { return }
        self.parked.remove(inst.id)
        self.hud.live = !self.parked.isDisjoint(with: Set(self.shown.map { $0.id }))
        guard let obj, let seq = obj["seq"] as? Int else {
          DispatchQueue.main.asyncAfter(deadline: .now() + 15) { self.longPoll(inst, since: since ?? 0) }
          return
        }
        let events = (obj["events"] as? [[String: Any]] ?? []).filter { ($0["type"] as? String) != "presence" }
        if since != nil && (!events.isEmpty || (obj["resync"] as? Bool) == true) { self.activitySoon(inst) }
        self.longPoll(inst, since: seq)
      }
    }
  }

  /// A refresh a beat after a bus event — one for a burst, not one per event.
  private func activitySoon(_ inst: Instance) {
    guard !actSoon.contains(inst.id) else { return }
    actSoon.insert(inst.id)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
      self?.actSoon.remove(inst.id)
      self?.refreshActivity(inst)
    }
  }

  private func toggleCombined() {
    combined.toggle()
    publish()
    render()
    refreshVisible()
  }

  private func toggleNotify() {
    notifyOn.toggle()
    publish()
  }

  /// What the HUD shows: the followed daemon's state, or every daemon's put together.
  private var shownActivity: Activity {
    combined ? Activity.combine(instances.map { acts[$0.id] ?? Activity() }) : (acts[selected.id] ?? Activity())
  }

  /// Copy the shown state into what the HUD watches.
  private func publish() {
    let s = snap
    hud.multi = multi
    hud.combined = combined
    hud.notify = notifyOn
    hud.title = multi ? "beadcause on \(selected.label)" : "beadcause"
    if combined {
      hud.up = instances.allSatisfy { snaps[$0.id].map { !$0.known || $0.up } ?? true }
      hud.asking = instances.reduce(0) { $0 + (snaps[$1.id]?.asking ?? 0) }
      let e = instances.compactMap { endorse[$0.id] }
      hud.endorse = e.isEmpty ? nil : e.reduce(0, +)
    } else {
      hud.up = !s.known || s.up
      hud.asking = s.asking
      hud.endorse = endorse[selected.id]
    }
    hud.local = selected.local
    hud.activity = shownActivity
  }

  private func openBead(_ o: Origin?, _ workspace: String, _ id: String) {
    // public/hashroute.js: a bead is `#<workspace>/<id>`, the slash escaped. The token
    // rides in the query, which has to come before the fragment.
    let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
    let key = "\(workspace)/\(id)".addingPercentEncoding(withAllowedCharacters: safe) ?? id
    let url = instance(o).page("/") + "#" + key
    run("/usr/bin/open", Env.browser.isEmpty ? [url] : ["-a", Env.browser, url])
  }

  private func open(_ o: Origin?, _ path: String) {
    // A path with a fragment (a notification's bead) keeps the token ahead of it.
    let parts = path.split(separator: "#", maxSplits: 1).map(String.init)
    let url = instance(o).page(parts[0].isEmpty ? "/" : parts[0]) + (parts.count > 1 ? "#" + parts[1] : "")
    run("/usr/bin/open", Env.browser.isEmpty ? [url] : ["-a", Env.browser, url])
  }

  // MARK: the icon

  private func render() {
    guard let button = item.button else { return }
    let symbol = !snap.known || snap.up ? "circle.hexagongrid.fill" : "circle.slash"
    let image = NSImage(systemSymbolName: symbol, accessibilityDescription: "beadcause")
    image?.isTemplate = true
    button.image = image
    button.imagePosition = .imageLeft
    // With more than one daemon, a remote pick is marked so the count is never mistaken
    // for this Mac's: "S 224" for neo-studio — the host's last dash-part, since its
    // first is the owner's name and every machine shares it.
    let tag = selected.label.split(separator: "-").last.map(String.init) ?? selected.label
    let mark = multi && !selected.local ? " \(tag.prefix(1).uppercased())" : ""
    let count = snap.up && snap.asking > 0 ? " \(snap.asking)" : ""
    // What is being worked, as a hammer and a count ahead of the asking count, so "beads
    // are moving" shows without opening anything (bc-4jcpe).
    let working = combined ? shownActivity.working : (snap.up ? (acts[selected.id]?.working ?? 0) : 0)
    let title = NSMutableAttributedString(string: mark)
    if working > 0, let hammer = NSImage(systemSymbolName: "hammer.fill", accessibilityDescription: "working") {
      hammer.isTemplate = true
      let att = NSTextAttachment()
      att.image = hammer
      att.bounds = CGRect(x: 0, y: -2, width: 12, height: 12)
      title.append(NSAttributedString(string: " "))
      title.append(NSAttributedString(attachment: att))
      title.append(NSAttributedString(string: "\(working)"))
    }
    title.append(NSAttributedString(string: count))
    button.attributedTitle = title
    button.toolTip = ([headline()] + instances.filter { $0.id != selected.id }.map { summary($0) })
      .joined(separator: "\n")
  }

  private func name(_ inst: Instance) -> String {
    multi ? "beadcause on \(inst.label)" : "beadcause"
  }

  private func headline() -> String {
    if let busy { return busy }
    let s = snap
    if !s.known { return "\(name(selected)) — checking…" }
    if !s.up { return "\(name(selected)) — the daemon is not answering" }
    var parts = ["\(name(selected)) — running"]
    if let w = acts[selected.id]?.working, w > 0 { parts.append("\(w) working") }
    parts.append(s.asking == 1 ? "1 bead asking you" : "\(s.asking) beads asking you")
    if let n = s.sessions { parts.append(n == 1 ? "1 live session" : "\(n) live sessions") }
    return parts.joined(separator: " · ")
  }

  /// One line per daemon for the switcher and the tooltip.
  private func summary(_ inst: Instance) -> String {
    let s = snaps[inst.id] ?? Snapshot()
    let state = !s.known ? "checking…" : !s.up ? "not answering" : "\(s.asking) asking"
    return "\(inst.label) — \(state)"
  }

  // MARK: the menu — rebuilt from the latest snapshot each time it opens

  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()

    let head = NSMenuItem(title: headline(), action: nil, keyEquivalent: "")
    head.isEnabled = false
    menu.addItem(head)
    menu.addItem(action("Show activity", #selector(showHudFromMenu), enabled: true, key: "a"))
    let bell = action("Notify me about activity", #selector(notifyFromMenu), enabled: true)
    bell.state = notifyOn ? .on : .off
    bell.indentationLevel = 1
    menu.addItem(bell)
    if multi {
      let all = action("Every machine in one list", #selector(combinedFromMenu), enabled: true)
      all.state = combined ? .on : .off
      all.indentationLevel = 1
      menu.addItem(all)
    }

    if snap.up {
      // Each space, then its workspaces with their own counts, busiest first; each row
      // opens the web app scoped to it. A workspace asking nothing is still listed — it
      // is a place you may want to open, and its absence would read as "not served here".
      let seg = { (x: String) in x.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? x }
      for space in snap.spaces {
        var title = "\(space.name) — \(space.count) asking"
        if space.muted { title += " (muted)" } else if space.quiet { title += " (quiet hours)" }
        let root = space.slug.isEmpty ? "/" : "/\(scopeRoot)/\(seg(space.slug))"
        let row = link(title, root)
        row.indentationLevel = 1
        menu.addItem(row)
        let order = Dictionary(uniqueKeysWithValues: space.workspaces.enumerated().map { ($1, $0) })
        let listed = space.workspaces.sorted {
          let a = snap.byWorkspace[$0] ?? 0, b = snap.byWorkspace[$1] ?? 0
          return a != b ? a > b : order[$0]! < order[$1]!
        }
        for ws in listed {
          let n = snap.byWorkspace[ws] ?? 0
          let w = link("\(ws) — \(n)", space.slug.isEmpty ? "/" : "\(root)/\(seg(ws))")
          w.indentationLevel = 3
          menu.addItem(w)
        }
      }
    }

    // Live sessions, one submenu per daemon that answers — every daemon, not only the one
    // the icon follows, since "where is that session" is the question and the answer may
    // be either machine.
    let withLive = instances.filter { (snaps[$0.id]?.up ?? false) && snaps[$0.id]?.live != nil }
    if !withLive.isEmpty {
      menu.addItem(.separator())
      for inst in withLive { menu.addItem(liveMenu(inst, snaps[inst.id]?.live ?? [])) }
    }

    // Talk to the advocate (bc-su2xm): per daemon, every workspace it serves. A click opens
    // an interactive claude under that workspace's advocate foundation, on the daemon that
    // serves it — in its tmux session on studio, shown here as a tab of the workspace's
    // -CC watch; an iTerm tab on this Mac.
    let talkable = instances.filter { snaps[$0.id]?.up ?? false }
    if !talkable.isEmpty {
      if withLive.isEmpty { menu.addItem(.separator()) }
      for inst in talkable { menu.addItem(advocateMenu(inst, snaps[inst.id]?.spaces ?? [])) }
    }

    // The switcher: every daemon, the one the icon follows ticked. ⌘1, ⌘2… in order.
    if multi {
      menu.addItem(.separator())
      let label = NSMenuItem(title: "Show", action: nil, keyEquivalent: "")
      label.isEnabled = false
      menu.addItem(label)
      for (n, inst) in instances.enumerated() {
        let i = NSMenuItem(title: summary(inst), action: #selector(pick(_:)),
                           keyEquivalent: n < 9 ? "\(n + 1)" : "")
        i.target = self
        i.representedObject = inst.id
        i.state = inst.id == selected.id ? .on : .off
        i.indentationLevel = 1
        menu.addItem(i)
      }
    }

    menu.addItem(.separator())
    let open = link(multi ? "Open beadcause on \(selected.label)" : "Open beadcause", "/")
    open.keyEquivalent = "o"
    menu.addItem(open)
    menu.addItem(link("Endorsement queue", "/endorse"))
    menu.addItem(link("Merge queue", "/prs"))
    menu.addItem(link("Docket", "/docket"))
    menu.addItem(link("Advocate console", "/monitor"))
    for i in menu.items where i.action == #selector(openPage(_:)) { i.isEnabled = snap.up }

    // The daemon controls are this Mac's whichever instance is shown — service.mjs only
    // reaches the launchd job here — so with a remote picked they say so.
    menu.addItem(.separator())
    let idle = busy == nil
    let here = multi && !selected.local ? " on this Mac" : ""
    let localSnap = snaps["local"] ?? Snapshot()
    if localSnap.known && !localSnap.up {
      menu.addItem(action("Start the daemon" + here, #selector(startDaemon), enabled: idle))
    } else {
      menu.addItem(action("Restart the daemon" + here, #selector(restartDaemon), enabled: idle))
      menu.addItem(action("Stop the daemon" + here, #selector(stopDaemon), enabled: idle))
    }
    menu.addItem(action("Show log" + here, #selector(showLog), enabled: true))
    menu.addItem(action("Refresh", #selector(refreshNow), enabled: true, key: "r"))

    menu.addItem(.separator())
    menu.addItem(action("Quit menu bar icon", #selector(quit), enabled: true, key: "q"))

    refresh()   // so the next open, and the icon, are current
  }

  private func liveMenu(_ inst: Instance, _ rows: [Live]) -> NSMenuItem {
    let title = (multi ? "Live sessions on \(inst.label)" : "Live sessions") + " (\(rows.count))"
    let top = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    let sub = NSMenu()
    sub.autoenablesItems = false
    if rows.isEmpty {
      let none = NSMenuItem(title: "None running", action: nil, keyEquivalent: "")
      none.isEnabled = false
      sub.addItem(none)
    }
    let hereUp = snaps["local"]?.up ?? false
    for r in rows {
      let i = NSMenuItem(title: r.title, action: nil, keyEquivalent: "")
      i.target = self
      if inst.local {
        i.action = #selector(raiseLocal(_:))
        i.representedObject = r.pid
        i.toolTip = "Bring its iTerm window to the front"
        i.isEnabled = hereUp
      } else {
        i.action = #selector(attachRemote(_:))
        i.representedObject = [inst.id, r.sessionId]
        if inst.ssh == nil {
          i.title += "  (no ssh in config)"
          i.isEnabled = false
        } else if r.tmuxSession == nil {
          i.title += "  (not in tmux)"
          i.isEnabled = false
        } else {
          i.toolTip = "Open an iTerm window attached to it: ssh \(inst.ssh!), tmux session \(r.tmuxSession!)"
          i.isEnabled = hereUp   // the attach is opened by this Mac's daemon
        }
      }
      sub.addItem(i)
    }
    // Watch a whole workspace (bc-xl7n.248): one iTerm window, a tab per session, over
    // tmux -CC. Only a remote with an ssh, and only workspaces that have a tmux session.
    let watchable = Array(Set(rows.filter { $0.tmuxSession != nil }.compactMap { $0.workspace })).sorted()
    if !inst.local && inst.ssh != nil && !watchable.isEmpty {
      sub.addItem(.separator())
      let w = NSMenuItem(title: "Watch workspace", action: nil, keyEquivalent: "")
      let wsub = NSMenu()
      wsub.autoenablesItems = false
      for name in watchable {
        let i = NSMenuItem(title: name, action: #selector(watchRemote(_:)), keyEquivalent: "")
        i.target = self
        i.representedObject = [inst.id, name]
        i.toolTip = "One iTerm window, a tab per session — needs iTerm Settings ▸ General ▸ tmux ▸ \"Tabs in a new window\""
        i.isEnabled = hereUp
        wsub.addItem(i)
      }
      w.submenu = wsub
      sub.addItem(w)
    }
    top.submenu = sub
    return top
  }

  private func advocateMenu(_ inst: Instance, _ spaces: [Space]) -> NSMenuItem {
    let top = NSMenuItem(title: multi ? "Talk to the advocate on \(inst.label)" : "Talk to the advocate", action: nil, keyEquivalent: "")
    let sub = NSMenu()
    sub.autoenablesItems = false
    var names: [String] = []
    for sp in spaces { for w in sp.workspaces where !names.contains(w) { names.append(w) } }
    if names.isEmpty {
      let none = NSMenuItem(title: "No workspaces", action: nil, keyEquivalent: "")
      none.isEnabled = false
      sub.addItem(none)
    }
    let hereUp = snaps["local"]?.up ?? false
    for name in names {
      let i = NSMenuItem(title: name, action: #selector(talkToAdvocate(_:)), keyEquivalent: "")
      i.target = self
      i.representedObject = [inst.id, name]
      if inst.local {
        i.toolTip = "A new iTerm tab: claude as \(name)'s advocate"
        i.isEnabled = hereUp
      } else if inst.ssh == nil {
        i.title += "  (no ssh in config)"
        i.isEnabled = false
      } else {
        i.toolTip = "claude as \(name)'s advocate, in tmux on \(inst.label), shown as a tab of the workspace's tmux -CC window"
        i.isEnabled = hereUp   // this Mac's daemon asks the remote, then opens the tab
      }
      sub.addItem(i)
    }
    top.submenu = sub
    return top
  }

  @objc private func talkToAdvocate(_ sender: NSMenuItem) {
    guard let pair = sender.representedObject as? [String], pair.count == 2 else { return }
    if pair[0] == "local" {
      post("/api/advocate-session", ["workspace": pair[1]])
    } else {
      post("/api/advocate-session", ["url": pair[0], "workspace": pair[1]])
    }
  }

  @objc private func watchRemote(_ sender: NSMenuItem) {
    guard let pair = sender.representedObject as? [String], pair.count == 2 else { return }
    post("/api/remote-watch", ["url": pair[0], "workspace": pair[1]])
  }

  @objc private func raiseLocal(_ sender: NSMenuItem) {
    guard let pid = sender.representedObject as? Int else { return }
    post("/api/session-focus", ["pid": pid, "action": "raise"])
  }

  @objc private func attachRemote(_ sender: NSMenuItem) {
    guard let pair = sender.representedObject as? [String], pair.count == 2 else { return }
    post("/api/remote-attach", ["url": pair[0], "sessionId": pair[1]])
  }

  /// POST to this Mac's daemon; a refusal is shown, since a click that does nothing is the
  /// one outcome worse than a sentence saying why.
  private func post(_ path: String, _ body: [String: Any]) {
    let here = Config.load().local
    guard let url = URL(string: here.base + path) else { return }
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "content-type")
    if !here.token.isEmpty { req.setValue(here.token, forHTTPHeaderField: "x-beadcause-token") }
    req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    URLSession.shared.dataTask(with: req) { data, resp, err in
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      if code == 200 { return }
      let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
      let why = obj?["error"] as? String ?? err?.localizedDescription ?? "the daemon answered \(code)"
      DispatchQueue.main.async {
        let alert = NSAlert()
        alert.messageText = path == "/api/advocate-session" ? "Could not open the advocate" : "Could not show that session"
        alert.informativeText = why
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
      }
    }.resume()
  }

  @objc private func pick(_ sender: NSMenuItem) {
    guard let id = sender.representedObject as? String else { return }
    selectedId = id
    UserDefaults.standard.set(id, forKey: Tray.selectedKey)
    render()
    publish()
    refresh()
  }

  private func link(_ title: String, _ path: String) -> NSMenuItem {
    let i = NSMenuItem(title: title, action: #selector(openPage(_:)), keyEquivalent: "")
    i.target = self
    i.representedObject = path
    return i
  }

  private func action(_ title: String, _ sel: Selector, enabled: Bool, key: String = "") -> NSMenuItem {
    let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
    i.target = self
    i.isEnabled = enabled
    return i
  }

  // MARK: actions

  @objc private func openPage(_ sender: NSMenuItem) {
    guard let path = sender.representedObject as? String else { return }
    let url = selected.page(path)
    // open(1) rather than NSWorkspace, so BEADCAUSE_BROWSER means what it means to
    // open-monitor.sh: `open -a <app>`; unset, the default browser.
    run("/usr/bin/open", Env.browser.isEmpty ? [url] : ["-a", Env.browser, url])
  }

  @objc private func startDaemon() { service("start", "Starting the daemon…") }
  @objc private func restartDaemon() { service("restart", "Restarting the daemon…") }

  @objc private func stopDaemon() {
    let alert = NSAlert()
    alert.messageText = "Stop the beadcause daemon?"
    alert.informativeText = "Advocates, the merge queue and the phone app all stop with it. It stays stopped until you start it again from this menu or with npm start."
    alert.addButton(withTitle: "Stop")
    alert.addButton(withTitle: "Cancel")
    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn { service("stop", "Stopping the daemon…") }
  }

  @objc private func showLog() { run("/usr/bin/open", ["-a", "Console", Env.log]) }
  @objc private func refreshNow() { refresh() }
  @objc private func notifyFromMenu() { toggleNotify() }
  @objc private func combinedFromMenu() { toggleCombined() }
  @objc private func showHudFromMenu() {
    // After the menu has gone, or the popover would open under a button still tracking it.
    DispatchQueue.main.async { [weak self] in self?.toggleHud() }
  }
  @objc private func quit() { NSApp.terminate(nil) }

  /// scripts/service.mjs, so the tray starts and stops the daemon exactly the way
  /// `npm start | stop | restart` does — the launchd argv lives in lib/service.js only.
  private func service(_ verb: String, _ label: String) {
    guard !Env.root.isEmpty else { return }
    busy = label
    render()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: Env.node)
    p.arguments = (Env.node == "/usr/bin/env" ? ["node"] : []) + ["\(Env.root)/scripts/service.mjs", verb]
    p.currentDirectoryURL = URL(fileURLWithPath: Env.root)
    if let h = FileHandle(forWritingAtPath: Env.log) {
      h.seekToEndOfFile()
      p.standardOutput = h
      p.standardError = h
    }
    p.terminationHandler = { [weak self] _ in
      DispatchQueue.main.async {
        self?.busy = nil
        self?.render()
        self?.refresh()
      }
    }
    do { try p.run() } catch {
      busy = nil
      render()
    }
  }

  @discardableResult
  private func run(_ exe: String, _ args: [String]) -> Bool {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    p.arguments = args
    return (try? p.run()) != nil
  }
}

if Env.selfTest { exit(selfTest()) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)   // no Dock icon, no app menu — the status item is all of it
let tray = Tray()
app.delegate = tray
app.run()
