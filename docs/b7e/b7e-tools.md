### Which outside tools a workspace runs on, whether they are installed here, and installing them — `b7e-tools`

`bc-xl7n.293`. Each workspace leans on programs beadcause does not ship: ehden runs on
OpenFOAM and Blender, delmar on a suite of its own. Nothing recorded that. On the studio
box OpenFOAM was the `openfoam11` apt package from a third-party repo somebody had added
by hand, and Blender was a tarball unpacked under `~/opt`. A fresh checkout found out
which tools it needed by failing. Adam asked for "an easy button for each beadspace to
install those tools for the space (on demand) so it's easy to setup the workflows where
ever the repo is checked out", and for the repo's advocate to be briefed on them.

```
b7e-tools -w <workspace>             the toolset, and what is present / missing on this host
b7e-tools --dir <checkout>           a checkout directly, no workspace needed
b7e-tools -w <workspace> --json      the same, as JSON
b7e-tools -w <workspace> --brief     the section an advocate or worker brief carries
b7e-tools -w <workspace> --install   offer each missing tool, ask y/N, run its recipe
```

**The toolset is the repo's own declaration.** `.beadcause/tools.json` sits at the
checkout root, the convention `b7e-checks` and `b7e-derived` already use, so it travels
with the checkout wherever that is. A workspace with an approved repo list reads every
repo's file. A tool two of them declare is listed once.

```json
{
  "tools": [
    {
      "name": "OpenFOAM",
      "why": "the CFD solver every duct sweep runs",
      "check": { "linux": "test -x /opt/openfoam11/bin/foamRun", "mac": "command -v foamRun" },
      "install": {
        "linux": [
          "sudo sh -c 'wget -qO - https://dl.openfoam.org/gpg.key > /etc/apt/trusted.gpg.d/openfoam.asc'",
          "sudo add-apt-repository -y http://dl.openfoam.org/ubuntu",
          "sudo apt-get update",
          "sudo apt-get install -y openfoam11"
        ],
        "mac": "brew install --cask openfoam"
      }
    },
    { "name": "jq", "check": "command -v jq", "install": { "linux": "sudo apt-get install -y jq", "mac": "brew install jq" } }
  ]
}
```

`check` is one shell line that exits 0 when the tool works here. `install` is one line or
a list of lines, run in order, stopping at the first failure. Each can be a plain value,
the same on both platforms, or keyed by `linux` and `mac`. Both platforms are expected:
Adam runs both. A tool with no `check` for this platform is shown as unknown (`?`), and
one with no recipe for it is shown as missing with no recipe. Neither is ever guessed
at. Every line runs in a login `bash` from the checkout root.

**Installing is on demand, per tool, and in a real terminal.** `--install` lists each
missing tool's recipe and asks `Install <name>? [y/N]`. Pressing Enter, or reaching the
end of input, means no (Adam: "confirmation per tool"). Each recipe line runs with this
terminal's stdin, so `sudo` can ask for a password. The tool is re-checked afterwards
rather than assumed to be fixed. The **Install missing** button on each workspace's row
in /admin's Trackers card runs this same command in an in-app terminal (`POST
/api/tools/install`) and takes you there. That terminal runs no `claude`, so it is not
offered for resume after a daemon restart.

**Agents are told, not trusted to install.** The advocate's survey and every worker
brief carry a "This workspace's toolset" section, built by `toolsetSection` in
`lib/toolset.js`. It lists each tool, why the repo uses it, and whether it is installed
on this host. Agents are told to use these tools, not to install a missing one
themselves, and to say plainly which tool stopped them. A repo with no `tools.json` gets
no section at all.

Exit codes: `0` everything is present, or nothing failed under `--install`. `1`
something is missing, or an install failed. `2` refused: bad usage, an unknown
workspace, no checkout, or no `.beadcause/tools.json`. See `lib/toolset.js`.
