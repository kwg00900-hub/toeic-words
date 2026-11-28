"""Merge tier files (S/A/B/C/P1 .txt, `word|pos|meaning`) and example files
(ex_*.txt, `word|example with [target]|collocations|derivatives|meaning_fix`)
into words.json. Duplicates keep the higher-priority tier. Run: python3 build.py"""
import json, pathlib, re

HERE = pathlib.Path(__file__).parent
TIERS = ["S", "A", "B", "C", "P1"]  # priority order


def rows(path, nfields):
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines()[1:], 2):
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split("|")]
        assert len(parts) == nfields, f"{path.name}:{n} expected {nfields} fields: {line!r}"
        yield n, parts


seen, out, dupes = {}, [], []
for tier in TIERS:
    for n, (word, pos, meaning) in rows(HERE / f"{tier}.txt", 3):
        assert word and pos and meaning, f"{tier}.txt:{n} empty field"
        key = word.lower()
        if key in seen:
            dupes.append(f"{word} ({seen[key]} & {tier})")
            continue
        seen[key] = tier
        out.append({"id": len(out) + 1, "word": word, "pos": pos, "meaning": meaning, "tier": tier})

by_word = {w["word"].lower(): w for w in out}
unknown, fixes = [], 0
for path in sorted(HERE.glob("ex_*.txt")):
    for n, (word, example, colloc, deriv, fix) in rows(path, 5):
        w = by_word.get(word.lower())
        if not w:
            unknown.append(f"{path.name}:{n} {word}")
            continue
        m = re.search(r"\[([^\]]+)\]", example)
        assert m, f"{path.name}:{n} example has no [target]: {example!r}"
        w["example"] = example
        w["collocations"] = [c.strip() for c in colloc.split(";") if c.strip() and c.strip() != "-"]
        w["derivatives"] = [d.strip() for d in deriv.split(";") if d.strip() and d.strip() != "-"]
        if fix:
            w["meaning"] = fix
            fixes += 1


# quality checks: POS/meaning groups line up, Korean meaning, example target looks like the word
POS = {"n", "v", "adj", "adv", "prep", "conj", "phr"}
warn = []
for w in out:
    pos = w["pos"].split(";")
    if not set(pos) <= POS:
        warn.append(f"{w['word']}: bad pos {w['pos']}")
    if len(pos) > 1 and len(w["meaning"].split(";")) != len(pos):
        warn.append(f"{w['word']}: {len(pos)} pos but meaning groups = {w['meaning']}")
    if not re.search(r"[가-힣]", w["meaning"]):
        warn.append(f"{w['word']}: meaning has no Korean")
    if "example" in w:
        target = re.search(r"\[([^\]]+)\]", w["example"]).group(1).lower()
        stem = w["word"].lower().replace("be ", "")[:4]
        if stem not in target.replace("é", "e"):  # irregular forms (rose, laid, lent...) show up here for eyeballing
            warn.append(f"{w['word']}: target [{target}]")
print("warnings:", len(warn))
for x in warn:
    print("  ", x)

missing = [w["word"] for w in out if "example" not in w]
(HERE / "words.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print("total", len(out), {t: sum(w["tier"] == t for w in out) for t in TIERS})
print("duplicates dropped:", len(dupes), ", ".join(dupes))
print("meaning fixes applied:", fixes)
print("example lines for unknown words:", len(unknown), ", ".join(unknown))
print("words without example:", len(missing), ", ".join(missing[:80]))
