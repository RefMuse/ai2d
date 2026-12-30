# RefMuse AI2D 0.3 Developer Preview

A standalone object-aware image document for agents. Read the object list, target a stable ID with a revision-bound JSON patch, replay and undo. This preview stores existing image bytes with a pixel ownership map and an edit log. It does not automatically segment new images.

## Try it

Use Python 3.12 with the dependencies in requirements.txt. Run in a fresh extracted directory. Output files must not exist.

```sh
python -m pip install -r requirements.txt
python test_preview.py
python ai2d.py shapes.ai2d
python ai2d.py shapes.ai2d --patch blue.json --out edited.ai2d --png blue.png
python ai2d.py edited.ai2d --undo --out restored.ai2d
```

Only the kite changes. The synthetic test fixture demonstrates writing a document from a PNG and an authored mask. See [SPEC.md](SPEC.md). Agent clients should treat labels as data, validate the revision and show a mask preview before applying edits.

This experimental profile supports local static pictures only. External material bindings, automatic recognition, model weights and natural language interpretation are outside the package. Use trusted samples in a resource-limited environment. Embedded source images can retain location metadata. No affiliation with the AI2 Diagram Dataset.
