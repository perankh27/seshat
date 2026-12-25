# Seshat README Screenshots

Drop clean, anonymized screenshots into this folder and uncomment the `### Screenshots` block in [README.md](../../README.md) and [README.de.md](../../README.de.md).

> **Privacy Reminder:** Always capture screenshots using a fresh **Demo Workspace** (*Luna* — click *"Create local demo workspace"* on a clean database) in English UI mode so no personal notes, URLs, or real data ever appear in screenshots.

## Recommended Shots

| Filename | What to show | Suggested size |
| --- | --- | --- |
| `desktop-workspace.png` | Main Desktop window showing **Luna** with sidebar, rich-text note (`[[wiki-links]]` / `@mentions`), and properties tab or inline chart | `1440×900` (16:10) |
| `timeseries-chart.png` | Interactive Time-Series Chart dialog (e.g. Luna's weight progression with delta & data points) | `1200×800` |
| `quick-capture.png` | Quick-Capture modal (`Ctrl+K`) with live parsed preview (`Luna weight 11.45 yesterday vet scale`) | `1000×650` |
| `mobile-pwa.png` | Mobile / iOS PWA or Android view showing the responsive layout or Journal Stream | `~430×900` (portrait) |

## Tip: Optimize PNGs Before Committing

```bash
# Optional: shrink PNG file sizes losslessly (oxipng or optipng)
oxipng -o 4 docs/screenshots/*.png
```
