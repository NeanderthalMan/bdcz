---
name: ui-check
description: Checking what a page or image actually looks like — serve a worktree's UI for a while, measure a page at phone widths in both themes, evaluate JavaScript against a served directory in headless Chrome, magnify a region of an image with pixel coordinates, build a labelled montage of screenshots, and clean up the headless Chromes checks leave behind. Use after a UI change, when asked to screenshot or eyeball a page, or when Chrome.app will not open a window.
---

# UI checks — look at the real thing

| When | Run |
|---|---|
| Serve this worktree's UI for a while, then stop | `b7e-preview [<minutes>]` |
| What a page looks like, in numbers, at 360/393px, dark and light | `b7e-eyeball <path>...` (`--measure <selector>`) |
| Evaluate JS against a served directory in headless Chrome, with screenshots | `b7e-probe --dir <root> --serve <subdir> --eval <js> --shot <name> --out <dir>` |
| Magnify a region of an image, with pixel gridlines | `b7e-zoom <image> x1,y1,x2,y2 --grid 10` |
| One labelled montage from a directory of images | `b7e-plate <dir>` |
| Which headless Chromes did checks leave behind? (they stop Chrome.app opening a window) | `b7e-chrome` |

A browser check in a fresh worktree needs its vendor files: run `node scripts/vendor.js` first.

For anything not in this table: `b7e-which "<your question in plain words>"`.
