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
//                         Accessibility grant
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
//
// Quit exits 0, and the plist's KeepAlive is {SuccessfulExit: false}: a crash is
// restarted, Quit stays quit until the next login.
//
// It keeps itself current: when this file changes on disk after it started — a deploy
// fast-forwarding main is exactly that — it exits 75, and scripts/tray.sh, which is what
// the LaunchAgent really runs, rebuilds it and starts the new one. Only a change *after*
// launch counts, so a source that will not compile cannot turn into a restart loop: the
// old binary is relaunched, sees the same file it started with, and stays up.

import AppKit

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

  static func load() -> Config {
    var c = Config()
    let url = URL(fileURLWithPath: "\(Env.configDir)/config.json")
    guard let data = try? Data(contentsOf: url),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return c }
    if let p = obj["port"] as? Int, p > 0 { c.port = p }
    if let t = obj["token"] as? String { c.token = t }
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
        c.remotes.append(Instance(id: u, label: label, base: u, token: entry["token"] as? String ?? "", ssh: ssh))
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

final class Tray: NSObject, NSApplicationDelegate, NSMenuDelegate {
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private var instances: [Instance] = Config.load().instances
  private var snaps: [String: Snapshot] = [:]     // by Instance.id
  private var busy: String?        // "Restarting the daemon…" while a service.mjs runs
  private var polling = false
  private var timer: Timer?
  private let launchedFrom = Env.root.isEmpty ? nil : modified(Env.source)

  /// Which daemon the icon follows. Remembered by id; a remote that has since left
  /// config.json falls back to this Mac rather than to nothing.
  private static let selectedKey = "selectedInstance"
  private var selectedId: String = UserDefaults.standard.string(forKey: Tray.selectedKey) ?? "local"
  private var selected: Instance { instances.first { $0.id == selectedId } ?? instances[0] }
  private var snap: Snapshot { snaps[selected.id] ?? Snapshot() }
  private var multi: Bool { instances.count > 1 }

  func applicationDidFinishLaunching(_ note: Notification) {
    let menu = NSMenu()
    menu.delegate = self
    menu.autoenablesItems = false
    item.menu = menu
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
      }
    }
    outer.notify(queue: .main) { [weak self] in
      guard let self else { return }
      self.instances = list
      self.snaps = fresh
      self.polling = false
      self.render()
      if Env.dump { self.dumpAndExit() }
    }
  }

  private func dumpAndExit() {
    print("title: \(item.button?.title ?? "")")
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
    exit(0)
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
    button.title = mark + count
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
        alert.messageText = "Could not show that session"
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

let app = NSApplication.shared
app.setActivationPolicy(.accessory)   // no Dock icon, no app menu — the status item is all of it
let tray = Tray()
app.delegate = tray
app.run()
