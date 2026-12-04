"""Merge lang/parts/*.json into lang/en.json (deep merge; later files win on conflicts, which are reported)."""
import json, pathlib, sys

root = pathlib.Path(__file__).resolve().parent.parent
parts = sorted((root / "lang" / "parts").glob("*.json"))

def merge(a, b, path=""):
    for k, v in b.items():
        p = f"{path}.{k}" if path else k
        if k in a and isinstance(a[k], dict) and isinstance(v, dict):
            merge(a[k], v, p)
        else:
            if k in a and a[k] != v:
                print(f"conflict: {p}: {a[k]!r} -> {v!r}", file=sys.stderr)
            a[k] = v

out = {}
for part in parts:
    merge(out, json.loads(part.read_text(encoding="utf-8")))
(root / "lang" / "en.json").write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
print(f"merged {len(parts)} parts -> lang/en.json")
