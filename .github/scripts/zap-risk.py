"""Summarize a ZAP JSON report by risk; fail on any High alert (zap-active.yml).

Usage: zap-risk.py REPORT.json > SUMMARY.md
Prints one table row per alert type (risk, confidence, ZAP rule, count, up to
three example URLs). Exits 1 if any alert is High risk, 2 if the report can't
be read, so a broken scan never looks clean.
"""

import json
import sys

RISK = {"3": "High", "2": "Medium", "1": "Low", "0": "Informational"}

try:
    with open(sys.argv[1], encoding="utf-8") as f:
        report = json.load(f)
    sites = report["site"]
except Exception as e:  # noqa: BLE001 - any failure means "no usable report"
    print(f"Could not read the ZAP report: {type(e).__name__}", file=sys.stderr)
    sys.exit(2)

rows = []
for site in sites:
    for alert in site.get("alerts", []):
        urls = sorted({i.get("uri", "") for i in alert.get("instances", [])})
        rows.append(
            (
                str(alert.get("riskcode", "0")),
                alert.get("confidence", ""),
                alert.get("pluginid", ""),
                alert.get("name", alert.get("alert", "")),
                alert.get("count", str(len(urls))),
                urls[:3],
            )
        )
rows.sort(key=lambda r: (-int(r[0]), r[3]))

print("| Risk | Confidence | Rule | Alert | Count | Examples |")
print("|---|---|---|---|---|---|")
for risk, conf, plugin, name, count, urls in rows:
    examples = "<br>".join(f"`{u}`" for u in urls)
    print(f"| {RISK.get(risk, risk)} | {conf} | {plugin} | {name} | {count} | {examples} |")
if not rows:
    print("| — | — | — | no alerts | 0 | |")
print()

high = [r for r in rows if r[0] == "3"]
if high:
    print(f"{len(high)} High-risk alert type(s): failing.", file=sys.stderr)
    sys.exit(1)
